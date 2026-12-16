import React, { useState, useMemo, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import StatusBadge from '../components/StatusBadge';
import DocStatusBadge from '../components/DocStatusBadge';
import DocumentUnlockModal from '../components/DocumentUnlockModal';
import PrintCompanyHeader from '../components/PrintCompanyHeader';
import VoucherPreviewModal from '../components/VoucherPreviewModal';
import ProcurementPrintModal from '../components/ProcurementPrintTemplates';
import PaymentRemindersPanel from '../components/PaymentRemindersPanel';
import CurrencyInput from '../components/CurrencyInput';
import PrivateAttachmentPreview from '../components/PrivateAttachmentPreview';
import { Badge, Button } from '../components/ui/IndustrialUI';
import { canActorCheckRequest, canActorApproveRequest } from '../utils/securityGuards';
import { isSupabaseMode } from '../utils/dataMode';
import { numberToVietnameseWords as formatVietnameseMoneyWords } from '../utils/numberToVietnameseWords';

// Hỗ trợ Giám đốc duyệt thẳng từ PENDING lẫn CHECKED ở Supabase mode (chống deadlock theo Migration 009, vẫn khóa Maker-Checker)
const canActorApproveRequestAdaptive = (req, actor) => {
  if (!req || !actor) return false;
  if (!isSupabaseMode()) return canActorApproveRequest(req, actor);
  const role = String(actor.role_code || actor.role || '').toUpperCase();
  if (role !== 'DIRECTOR') return false;
  if (!['PENDING', 'CHECKED'].includes(req.status)) return false;
  const creatorId = String(req.created_by || '').trim();
  const actorId = String(actor.id || '').trim();
  if (creatorId && actorId && creatorId === actorId) return false;
  return true;
};

const formatApprovalTime = (raw) => {
  if (!raw) return '';
  if (typeof raw === 'string' && raw.includes('T')) {
    const dt = new Date(raw);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toLocaleString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      });
    }
  }
  return String(raw);
};

// Tái sử dụng nguồn đọc số tiền chuẩn duy nhất từ src/utils/numberToVietnameseWords.js
const docSoThanhChu = (soTien) => {
  const num = Math.round(Number(soTien || 0));
  if (num <= 0) return 'Không đồng';
  return formatVietnameseMoneyWords(num, 'đồng chẵn.');
};

const REQUEST_TYPE_LABELS = {
  PAYMENT: 'Đề nghị thanh toán',
  ADVANCE: 'Đề nghị tạm ứng',
  PROPOSAL: 'Tờ trình / Báo giá',
  REPORT: 'Báo cáo nội bộ',
};

export default function Requests({ searchQuery = '', embedded = false, onCreateVoucherFromRequest = null, setActiveTab = null }) {
  const { userProfile } = useAuth();
  const canAccessReminders =
    !embedded && ['DIRECTOR', 'ACCOUNTANT'].includes(String(userProfile?.role_code || '').toUpperCase());
  const [activeView, setActiveView] = useState(() => {
    if (typeof window !== 'undefined') {
      const pending = window.sessionStorage.getItem('hsp_pending_requests_view');
      if (pending === 'REMINDERS') {
        window.sessionStorage.removeItem('hsp_pending_requests_view');
        return 'REMINDERS';
      }
    }
    return 'REQUESTS';
  });
  const [urgentRemindersCount, setUrgentRemindersCount] = useState(0);

  useEffect(() => {
    if (!canAccessReminders && activeView === 'REMINDERS') {
      setActiveView('REQUESTS');
    }
  }, [canAccessReminders, activeView]);
  const {
    requests,
    stations,
    actOnRequest,
    createRequest,
    markRequestPrinted,
    loadMoreCashAndRequests,
    unlockDocument,
    lockDocument,
    isPeriodLocked,
    systemConfig,
    voucherVault = [],
    numberToVietnameseWords,
    settleAdvanceRequest,
  } = useData();

  const [statusFilter, setStatusFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [selectedRequest, setSelectedRequest] = useState(null);
  const [dnttPrintRequest, setDnttPrintRequest] = useState(null);
  const [printVoucherRequest, setPrintVoucherRequest] = useState(null);
  const [printMau04TTRequest, setPrintMau04TTRequest] = useState(null);
  const [previewVoucherNo, setPreviewVoucherNo] = useState(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [approvalNote, setApprovalNote] = useState('');
  const [unlockingDoc, setUnlockingDoc] = useState(null);
  const [rejectingId, setRejectingId] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const [uiErrorBanner, setUiErrorBanner] = useState('');
  const [uiSuccessBanner, setUiSuccessBanner] = useState('');
  const notifyUiError = (msg) => {
    setUiErrorBanner(msg || 'Có lỗi xảy ra.');
    setTimeout(() => setUiErrorBanner(''), 7000);
  };
  const notifyUiSuccess = (msg) => {
    setUiSuccessBanner(msg || '');
    setTimeout(() => setUiSuccessBanner(''), 6000);
  };

  // State quyết toán hoàn ứng Mẫu 04-TT (TK 141)
  const [settlingRequest, setSettlingRequest] = useState(null);
  const [settleSpentItems, setSettleSpentItems] = useState([
    { id: 1, invoice_ref: '', description: '', expense_account: '641', amount: '' },
  ]);
  const [settleRefundDest, setSettleRefundDest] = useState('1111-VP');
  const [settleExcessSource, setSettleExcessSource] = useState('1111-VP');
  const [settleNotes, setSettleNotes] = useState('');

  // State cho Form tạo đề nghị mới
  const [newForm, setNewForm] = useState({
    request_type: 'PAYMENT',
    prefix: '#DNTT',
    station_id: userProfile.station_id || '',
    title: '',
    amount: '',
    beneficiary_info: '',
    reason: '',
    is_tax_valid: true,
  });
  const [selectedFile, setSelectedFile] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const formatVND = (num) => {
    if (!num || Number(num) === 0) return '-';
    return new Intl.NumberFormat('vi-VN').format(num);
  };

  // Hàng chờ Đã duyệt -> Chờ chi quỹ (Tự động hóa 3 bước)
  const readyToDisburseRequests = useMemo(() => {
    if (!['DIRECTOR', 'ACCOUNTANT'].includes(userProfile?.role_code)) return [];
    const vaultedRefs = new Set(
      (Array.isArray(voucherVault) ? voucherVault : [])
        .map((v) => String(v?.source_ref_id || '').trim())
        .filter(Boolean)
    );
    return (Array.isArray(requests) ? requests : []).filter(
      (r) =>
        r.status === 'APPROVED' &&
        !r.disbursed_voucher_no &&
        !vaultedRefs.has(String(r.id)) &&
        Number(r.amount || 0) > 0
    );
  }, [requests, voucherVault, userProfile?.role_code]);

  // Lọc danh sách theo Tab Trạng thái, Loại phiếu và Ô tìm kiếm
  const filteredList = useMemo(() => {
    return requests.filter((req) => {
      if (statusFilter !== 'ALL' && req.status !== statusFilter) return false;
      if (typeFilter !== 'ALL' && req.request_type !== typeFilter) return false;

      const q = searchQuery.trim().toLowerCase();
      if (q) {
        const matchCode = req.request_code.toLowerCase().includes(q);
        const matchTitle = req.title.toLowerCase().includes(q);
        const matchRequester = req.requester_name.toLowerCase().includes(q);
        const matchStation = req.station_name.toLowerCase().includes(q);
        if (!matchCode && !matchTitle && !matchRequester && !matchStation) return false;
      }
      return true;
    });
  }, [requests, statusFilter, typeFilter, searchQuery]);

  // Danh sách sắp xếp ưu tiên phiếu chờ duyệt lên đầu cho Mobile
  const mobileSortedList = useMemo(() => {
    return [...filteredList].sort((a, b) => {
      const aPending = a.status === 'PENDING' || a.status === 'CHECKED';
      const bPending = b.status === 'PENDING' || b.status === 'CHECKED';
      if (aPending && !bPending) return -1;
      if (!aPending && bPending) return 1;
      return 0;
    });
  }, [filteredList]);

  // Xử lý tạo mới tờ trình (upload Storage erp-attachments/requests/ qua createRequest)
  const handleCreateSubmit = async (e) => {
    e.preventDefault();
    if (!newForm.title.trim() || !newForm.reason.trim()) return;
    setSubmitting(true);
    try {
      await createRequest(newForm, selectedFile);
      setShowCreateModal(false);
      setNewForm({
        request_type: 'PAYMENT',
        prefix: '#DNTT',
        station_id: userProfile.station_id || '',
        title: '',
        amount: '',
        beneficiary_info: '',
        reason: '',
        is_tax_valid: true,
      });
      setSelectedFile(null);
      setUiSuccessBanner('Đã lập phiếu đề nghị thành công!');
      setTimeout(() => setUiSuccessBanner(''), 5000);
    } catch (err) {
      notifyUiError(err?.message || 'Không thể tạo phiếu đề nghị. Vui lòng kiểm tra lại dữ liệu.');
    } finally {
      setSubmitting(false);
    }
  };

  // Xử lý bấm Kiểm tra (Kế toán) hoặc Phê duyệt (Giám đốc) có kiểm tra 2 cấp & Maker-Checker
  const handleAction = async (status) => {
    if (!selectedRequest) return;
    try {
      await actOnRequest(selectedRequest.id, status, approvalNote);
      setApprovalNote('');
      setSelectedRequest(null);
    } catch (err) {
      notifyUiError(err?.message || 'Thao tác bị chặn bởi quy chế kiểm soát nội bộ.');
    }
  };

  // In Lệnh chi
  const handlePrintNow = () => {
    if (printVoucherRequest) {
      markRequestPrinted(printVoucherRequest.id);
    }
    window.print();
  };

  return (
    <div>
      {/* CSS ẩn các phần thừa khi bấm In Lệnh Chi */}
      <style>{`
        @media print {
          body * {
            visibility: hidden;
          }
          #printable-voucher-area, #printable-voucher-area * {
            visibility: visible;
          }
          #printable-voucher-area {
            position: fixed;
            left: 0;
            top: 0;
            width: 100%;
            background: white;
            padding: 20px;
            box-shadow: none !important;
          }
          .no-print {
            display: none !important;
          }
        }
      `}</style>

      {/* Page Header */}
      {!embedded ? (
        <div className="mb-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h1 className="text-[22px] leading-[30px] font-bold tracking-[-0.02em] text-[var(--ink)]">
                {canAccessReminders && activeView === 'REMINDERS'
                  ? 'Lịch chi định kỳ & Nhắc hạn thanh toán'
                  : 'Đề nghị chi & Tạm ứng'}
              </h1>
            </div>
            {(!canAccessReminders || activeView === 'REQUESTS') && (
              <Button
                type="button"
                variant="primary"
                onClick={() => setShowCreateModal(true)}
                className="self-start sm:self-auto"
              >
                <i className="ph ph-plus text-sm"></i>
                <span>Tạo đề xuất</span>
              </Button>
            )}
          </div>

          {canAccessReminders && (
            <div className="inline-flex items-center p-1 rounded-[var(--radius-md)] bg-[var(--surface-muted)] border border-[var(--line)] gap-1">
              <button
                type="button"
                onClick={() => setActiveView('REQUESTS')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  activeView === 'REQUESTS'
                    ? 'bg-white text-[var(--ink)] shadow-sm'
                    : 'text-[var(--mute)] hover:text-[var(--ink)]'
                }`}
              >
                Đề nghị Chi & Tạm ứng
              </button>
              <button
                type="button"
                onClick={() => setActiveView('REMINDERS')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                  activeView === 'REMINDERS'
                    ? 'bg-white text-[var(--ink)] shadow-sm'
                    : 'text-[var(--mute)] hover:text-[var(--ink)]'
                }`}
              >
                <i className="ph ph-bell-ringing text-sm"></i>
                <span>Lịch chi định kỳ & Nhắc hạn</span>
                {urgentRemindersCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-[var(--flame-soft)] text-[var(--flame)] tabular-nums">
                    {urgentRemindersCount}
                  </span>
                )}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="flex items-center justify-between mb-4 gap-3">
          <h2 className="text-sm font-bold text-[var(--ink)]">Đề nghị chi, Tạm ứng (141) & Hoàn ứng</h2>
          <Button
            type="button"
            variant="primary"
            onClick={() => setShowCreateModal(true)}
          >
            <i className="ph ph-plus text-sm"></i>
            <span>Tạo đề xuất</span>
          </Button>
        </div>
      )}

      {canAccessReminders && activeView === 'REMINDERS' ? (
        <PaymentRemindersPanel
          setActiveTab={setActiveTab}
          onSwitchToRequests={() => setActiveView('REQUESTS')}
          onUrgentCountChange={setUrgentRemindersCount}
        />
      ) : (
      <>

      {uiErrorBanner && (
        <div className="mb-4 px-4 py-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-xs font-medium text-[var(--flame)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <i className="ph ph-warning-circle text-base shrink-0"></i>
            <span>{uiErrorBanner}</span>
          </div>
          <button type="button" onClick={() => setUiErrorBanner('')} className="cursor-pointer">
            <i className="ph ph-x text-sm"></i>
          </button>
        </div>
      )}

      {uiSuccessBanner && (
        <div className="mb-4 px-4 py-3 rounded-[var(--radius-md)] bg-[var(--ok-soft)] border border-[var(--ok)]/25 text-xs font-medium text-[var(--ok)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <i className="ph ph-check-circle text-base shrink-0"></i>
            <span>{uiSuccessBanner}</span>
          </div>
          <button type="button" onClick={() => setUiSuccessBanner('')} className="cursor-pointer">
            <i className="ph ph-x text-sm"></i>
          </button>
        </div>
      )}

      {/* Hàng chờ Chờ chi quỹ (Tự động hóa 3 bước sau khi Giám đốc duyệt) */}
      {onCreateVoucherFromRequest && readyToDisburseRequests.length > 0 && (
        <div className="bg-white border border-teal-200/80 rounded-[var(--radius-lg)] p-4 mb-4-[0_2px_12px_-3px_rgba(13,148,136,0.08)] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="w-8 h-8 rounded-[var(--radius-md)] bg-[#E8F7F4] text-[#0D9488] flex items-center justify-center shrink-0">
                <i className="ph ph-lightning text-lg"></i>
              </span>
              <div>
                <h3 className="text-xs font-bold text-slate-900  tracking-wide">
                  Hàng chờ Chờ chi quỹ ({readyToDisburseRequests.length} phiếu đã duyệt)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Bấm 1 chạm để điền sẵn 100% số tiền, đối tượng, diễn giải, định khoản & chứng từ đính kèm
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {readyToDisburseRequests.map((req) => (
              <div
                key={req.id}
                className="p-3 rounded-[var(--radius-md)] bg-[#F4FAF9]/80 border border-slate-100 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <span className="font-mono font-bold text-teal-700">{req.request_code}</span>
                    <span className="text-slate-400">•</span>
                    <span className="font-semibold text-slate-700 truncate">
                      {req.beneficiary_info || req.requester_name}
                    </span>
                  </div>
                  <div className="text-xs font-bold text-slate-900 truncate mt-0.5">{req.title}</div>
                  <div className="text-xs font-mono font-bold text-rose-700 tabular-nums mt-0.5">
                    {formatVND(req.amount)} ₫
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onCreateVoucherFromRequest(req)}
                  className="px-3 py-2 bg-[#0D9488] hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-[11px] font-bold flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
                >
                  <i className="ph ph-file-plus text-sm"></i>
                  <span>Tạo Phiếu Chi / UNC tự động</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filter Bar */}
      <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-4 mb-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
        {/* Status Filter Pills */}
        <div className="flex flex-wrap gap-1.5">
          {[
            { id: 'ALL', label: 'Tất cả', count: requests.length },
            { id: 'PENDING', label: 'Chờ KT kiểm tra', count: requests.filter((r) => r.status === 'PENDING').length },
            { id: 'CHECKED', label: 'Chờ Sếp duyệt', count: requests.filter((r) => r.status === 'CHECKED').length },
            { id: 'APPROVED', label: 'Đã duyệt', count: requests.filter((r) => r.status === 'APPROVED').length },
            { id: 'REJECTED', label: 'Từ chối', count: requests.filter((r) => r.status === 'REJECTED').length },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 ${
                statusFilter === tab.id
                  ? 'bg-[var(--teal)] text-white'
                  : 'bg-gray-50 text-gray-600 hover:bg-gray-100'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`px-1.5 py-0.2 rounded-[var(--radius-sm)] text-[11px] ${
                  statusFilter === tab.id ? 'bg-[var(--teal)] text-white' : 'bg-gray-200 text-gray-700'
                }`}
              >
                {tab.count}
              </span>
            </button>
          ))}
        </div>

        {/* Type Filter Dropdown */}
        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-500">Loại chứng từ:</span>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="bg-gray-50 border border-gray-200 rounded-lg px-3 py-1.5 text-xs font-medium text-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500"
          >
            <option value="ALL">Tất cả loại phiếu</option>
            <option value="PAYMENT">Đề nghị thanh toán</option>
            <option value="ADVANCE">Đề nghị tạm ứng</option>
            <option value="PROPOSAL">Tờ trình / Báo giá</option>
          </select>
        </div>
      </div>

      {/* =========================================================================
          DANH SÁCH THẺ DUYỆT DỌC MOBILE (DUYỆT 1 CHẠM TRÊN < 768px - NOTE 3)
          ========================================================================= */}
      <div className="md:hidden space-y-3">
        {mobileSortedList.length === 0 ? (
          <div className="p-8 text-center bg-white rounded-[var(--radius-lg)] border border-slate-200 text-slate-500 text-xs">
            Không có đề xuất nào khớp bộ lọc.
          </div>
        ) : (
          mobileSortedList.map((req) => {
            const canAccountantCheck = canActorCheckRequest(req, userProfile);
            const canDirectorApprove = canActorApproveRequestAdaptive(req, userProfile);
            const isPending = req.status === 'PENDING' || req.status === 'CHECKED';

            return (
              <div
                key={req.id}
                className={`bg-white rounded-[var(--radius-lg)] border p-4 space-y-3 transition-all ${
                  isPending
                    ? 'border-amber-300 ring-1 ring-amber-200/60 bg-amber-50/15'
                    : 'border-slate-200/80'
                }`}
              >
                {/* Header thẻ: Mã phiếu + Badge loại + Trạng thái */}
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-mono font-bold text-slate-900 text-xs bg-slate-100 px-2 py-0.5 rounded-lg">
                        {req.request_code}
                      </span>
                      <span className="text-[11px] font-semibold text-teal-800 bg-teal-50 border border-teal-200 px-2 py-0.5 rounded-[var(--radius-sm)]">
                        {REQUEST_TYPE_LABELS[req.request_type] || req.request_type}
                      </span>
                    </div>
                    <span className="text-[11px] text-slate-400 font-medium block mt-1">
                      {req.created_at ? new Date(req.created_at).toLocaleDateString('vi-VN') : 'Mới tạo'}
                    </span>
                  </div>

                  <div className="flex flex-col items-end gap-1">
                    <StatusBadge status={req.status} />
                    <DocStatusBadge status={req.doc_status} />
                  </div>
                </div>

                {/* Nội dung chi & Người đề nghị */}
                <div>
                  <h4 className="text-sm font-bold text-slate-900 leading-snug">
                    {req.title}
                  </h4>
                  <div className="text-xs text-slate-500 flex items-center gap-1.5 mt-1">
                    <i className="ph ph-user text-slate-400"></i>
                    <span>{req.requester_name}</span>
                    <span>•</span>
                    <i className="ph ph-gas-pump text-slate-400"></i>
                    <span>{req.station_name || 'Văn phòng'}</span>
                  </div>
                </div>

                {/* Số tiền nổi bật */}
                <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] flex items-baseline justify-between">
                  <span className="text-[11px] font-bold text-slate-500 ">
                    Số tiền đề nghị
                  </span>
                  <div className="text-right">
                    <div className="text-xl font-black text-slate-900 tabular-nums">
                      {formatVND(req.amount)} ₫
                    </div>
                    {req.amount > 0 && (
                      <span className="text-[11px] text-slate-400 block italic">
                        {numberToVietnameseWords ? numberToVietnameseWords(req.amount) : docSoThanhChu(req.amount)}
                      </span>
                    )}
                  </div>
                </div>

                {/* Nút xem ảnh chứng từ / đính kèm nếu có */}
                {req.attachment_name && (
                  <div className="pt-0.5">
                    <button
                      type="button"
                      onClick={() => setSelectedRequest(req)}
                      className="w-full min-h-[36px] px-3 py-1.5 bg-teal-50/60 hover:bg-teal-100/80 border border-teal-200 rounded-[var(--radius-md)] text-xs font-bold text-teal-800 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <i className="ph ph-paperclip text-sm"></i>
                      <span>Xem chứng từ: {req.attachment_name}</span>
                    </button>
                  </div>
                )}

                {/* Khu vực thao tác phê duyệt 1 chạm */}
                {isPending && (canDirectorApprove || canAccountantCheck) ? (
                  <div className="pt-2 border-t border-slate-100 space-y-2">
                    {rejectingId === req.id ? (
                      <div className="p-2.5 bg-rose-50 rounded-[var(--radius-md)] border border-rose-200 space-y-2 animate-fadeIn">
                        <label className="block text-[11px] font-bold text-rose-800">
                          Lý do từ chối phiếu:
                        </label>
                        <input
                          type="text"
                          placeholder="Nhập lý do từ chối..."
                          value={rejectReason}
                          onChange={(e) => setRejectReason(e.target.value)}
                          className="w-full min-h-[38px] px-2.5 py-1 bg-white border border-rose-300 rounded-lg text-xs text-slate-800 focus:outline-none"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setRejectingId(null);
                              setRejectReason('');
                            }}
                            className="flex-1 min-h-[36px] bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-600 cursor-pointer"
                          >
                            Hủy
                          </button>
                          <button
                            type="button"
                            disabled={!rejectReason.trim()}
                            onClick={async () => {
                              await actOnRequest(req.id, 'REJECTED', rejectReason);
                              setRejectingId(null);
                              setRejectReason('');
                            }}
                            className="flex-1 min-h-[36px] bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold disabled:opacity-50 cursor-pointer"
                          >
                            Xác nhận từ chối
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setRejectingId(req.id)}
                          className="min-h-[44px] px-3 py-2 bg-white hover:bg-rose-50 border border-rose-300 text-rose-700 rounded-[var(--radius-md)] text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <i className="ph ph-x-circle text-base"></i>
                          <span>Từ chối</span>
                        </button>

                        <button
                          type="button"
                          onClick={async () => {
                            const nextStatus = canDirectorApprove ? 'APPROVED' : 'CHECKED';
                            await actOnRequest(req.id, nextStatus, 'Duyệt nhanh 1 chạm qua Mobile');
                          }}
                          className="min-h-[44px] px-3 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <i className="ph ph-check-circle text-base"></i>
                          <span>{canDirectorApprove ? 'Duyệt ngay' : 'Xác nhận kiểm tra'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
                    <span className="text-[11px] text-slate-500">
                      {req.status === 'APPROVED' ? '✓ Đã phê duyệt' : req.status === 'REJECTED' ? '✕ Đã từ chối' : 'Chờ xử lý'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedRequest(req)}
                      className="text-teal-700 font-bold hover:underline cursor-pointer"
                    >
                      Xem chi tiết &rarr;
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Main Requests Table (Desktop >= 768px) */}
      <div className="hidden md:block bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                <th className="px-6 py-3.5">Mã Phiếu</th>
                <th className="px-6 py-3.5">Tiêu đề / Nội dung</th>
                <th className="px-6 py-3.5">Người đề nghị</th>
                <th className="px-6 py-3.5 text-right">Số tiền / Giá trị</th>
                <th className="px-6 py-3.5 text-center">Trạng thái</th>
                <th className="px-6 py-3.5 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-sm">
              {filteredList.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <div className="w-12 h-12 rounded-[var(--radius-lg)] bg-slate-50 flex items-center justify-center text-slate-400">
                        <i className="ph ph-tray text-2xl"></i>
                      </div>
                      <span className="font-semibold text-slate-600">Không có tờ trình hoặc đề nghị thanh toán nào khớp bộ lọc</span>
                      <span className="text-xs text-slate-400">Hãy thay đổi bộ lọc trạng thái hoặc bấm "Tạo Đề Xuất Mới" ở góc trên.</span>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredList.map((req) => {
                  const avatarChar = req.requester_name.split(' ').pop()?.charAt(0) || 'U';
                  const canAccountantCheck = canActorCheckRequest(req, userProfile);
                  const canDirectorApprove = canActorApproveRequestAdaptive(req, userProfile);
                  const isAdvance = req.request_type === 'ADVANCE' || req.request_code?.startsWith('#TU-');
                  const isSettled = Boolean(req.is_settled || req.settlement_status === 'SETTLED');

                  return (
                    <tr key={req.id} className="hover:bg-gray-50 transition-colors">
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="font-semibold text-gray-900">{req.request_code}</div>
                        <div className="text-[11px] text-gray-400">
                          {REQUEST_TYPE_LABELS[req.request_type] || 'Đề nghị'}
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <div className="text-gray-900 font-medium">{req.title}</div>
                        <div className="text-gray-500 text-xs flex items-center gap-2 mt-0.5">
                          <span>{req.station_name}</span>
                          {req.attachment_name && (
                            <span className="inline-flex items-center gap-1 text-[var(--teal)] bg-[var(--teal-soft)] px-1.5 py-0.5 rounded text-[11px]">
                              <i className="ph ph-paperclip"></i> {req.attachment_name}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 mt-1">
                          {req.is_tax_valid !== false ? (
                            <span className="inline-flex items-center gap-1 text-[11px] text-green-700 bg-green-50 border border-green-200 px-1.5 py-0.5 rounded font-medium">
                              <i className="ph ph-check"></i> Có HĐ GTGT (TK {req.station_id ? '641' : '642'})
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded font-medium">
                              <i className="ph ph-warning"></i> Loại trừ thuế (TK 6428)
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <div className="w-6 h-6 rounded-full bg-gray-200 flex items-center justify-center text-xs font-medium text-gray-600">
                            {avatarChar}
                          </div>
                          <span>{req.requester_name}</span>
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-right tabular-nums font-semibold text-slate-900">
                        {req.amount > 0 ? `${formatVND(req.amount)} ₫` : '-'}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex flex-col items-start gap-1">
                          <div className="flex items-center gap-1.5">
                            <StatusBadge status={req.status} />
                            <DocStatusBadge status={req.doc_status} />
                            {isPeriodLocked && isPeriodLocked(req.created_at) && (
                              <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-slate-100 text-slate-700 border border-slate-300 flex items-center gap-1">
                                <i className="ph ph-lock"></i> Đã khóa sổ kỳ
                              </span>
                            )}
                          </div>
                          {req.status === 'APPROVED' && req.is_printed && (
                            <span className="inline-flex items-center gap-1 text-[11px] text-gray-500">
                              <i className="ph ph-printer"></i> Đã in trình ký
                            </span>
                          )}
                          {isAdvance && (req.status === 'APPROVED' || req.status === 'PAID') && (
                            <div className="mt-0.5">
                              {isSettled ? (
                                <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-teal-100 text-teal-800 border border-teal-200 inline-flex items-center gap-1">
                                  <i className="ph ph-check-circle"></i> Đã hoàn ứng (141 = 0)
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300 inline-flex items-center gap-1">
                                  <i className="ph ph-hourglass-high"></i> Đang treo Tạm ứng 141
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-right">
                        <div className="flex items-center justify-end gap-2">
                          {req.request_type === 'PAYMENT' && req.amount > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setDnttPrintRequest(req);
                                if (typeof markRequestPrinted === 'function') markRequestPrinted(req.id);
                              }}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white text-slate-800 hover:bg-slate-50 border border-slate-200 transition-colors cursor-pointer"
                              title="In Giấy Đề Nghị Thanh Toán (Mẫu riêng chuẩn công ty A4)"
                            >
                              <i className="ph ph-printer text-sm"></i> In ĐNTT
                            </button>
                          )}
                          {req.request_type !== 'PAYMENT' && req.status === 'APPROVED' && req.amount > 0 && (
                            <button
                              onClick={() => setPrintVoucherRequest(req)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-gray-100 text-gray-700 hover:bg-[var(--teal-soft)] hover:text-[var(--teal)] border border-gray-200 transition-colors"
                              title="Xem trước và in mẫu biểu trình ký A4 theo Thông tư 99/2025/TT-BTC"
                            >
                              <i className="ph ph-printer text-sm"></i> In trình ký
                            </button>
                          )}

                          {/* Hoàn ứng Tạm ứng TK 141 */}
                          {isAdvance && (req.status === 'APPROVED' || req.status === 'PAID') && (
                            isSettled ? (
                              <button
                                type="button"
                                onClick={() => setPrintMau04TTRequest(req)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 transition-colors"
                                title="In Giấy Thanh toán Tiền Tạm ứng (Mẫu 04-TT / TT99)"
                              >
                                <i className="ph ph-printer text-xs"></i> Mẫu 04-TT
                              </button>
                            ) : (
                              ['ACCOUNTANT', 'DIRECTOR'].includes(userProfile?.role_code) && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSettlingRequest(req);
                                    setSettleSpentItems([
                                      {
                                        id: 1,
                                        invoice_ref: '',
                                        description: req.title || 'Chi phí hoạt động',
                                        expense_account: req.station_id ? '641' : '642',
                                        amount: req.amount || '',
                                      },
                                    ]);
                                    setSettleRefundDest('1111-VP');
                                    setSettleExcessSource('1111-VP');
                                    setSettleNotes(`Quyết toán hoàn ứng cho đề nghị ${req.request_code}`);
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold bg-[var(--teal)] hover:bg-[var(--teal)] text-white transition-colors"
                                  title="Lập bảng kê quyết toán chi phí & đóng vòng tạm ứng tài khoản 141"
                                >
                                  <i className="ph ph-check-square-offset text-xs"></i> Lập Hoàn ứng (TT141)
                                </button>
                              )
                            )
                          )}

                          {req.disbursed_voucher_no && (
                            <button
                              type="button"
                              onClick={() => setPreviewVoucherNo(req.disbursed_voucher_no)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 transition-colors"
                              title="Xem & In Phiếu Chi / UNC đã lập"
                            >
                              <i className="ph ph-printer text-xs"></i> {req.disbursed_voucher_no}
                            </button>
                          )}

                          {req.status === 'APPROVED' &&
                            !req.disbursed_voucher_no &&
                            onCreateVoucherFromRequest &&
                            ['ACCOUNTANT', 'DIRECTOR'].includes(userProfile?.role_code) && (
                              <button
                                type="button"
                                onClick={() => onCreateVoucherFromRequest(req)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold bg-[#0D9488] hover:bg-teal-700 text-white transition-colors"
                                title="Tạo Phiếu Chi / UNC tự động từ đề nghị đã duyệt"
                              >
                                <i className="ph ph-lightning text-xs"></i> Tạo PC / UNC
                              </button>
                            )}

                          {/* Mở khóa chứng từ (chỉ DIRECTOR và ACCOUNTANT khi POSTED) */}
                          {req.doc_status === 'POSTED' && ['ACCOUNTANT', 'DIRECTOR'].includes(userProfile?.role_code) && (
                            <button
                              type="button"
                              onClick={() =>
                                setUnlockingDoc({
                                  collection: 'requests',
                                  id: req.id,
                                  code: req.request_code,
                                  title: req.title,
                                  amount: req.amount,
                                })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold bg-amber-500 hover:bg-amber-600 text-white transition-colors"
                              title="Mở khóa phiếu chi đã duyệt về bản nháp để điều chỉnh"
                            >
                              <i className="ph ph-lock-open text-xs"></i> Mở khóa
                            </button>
                          )}

                          <button
                            onClick={() => setSelectedRequest(req)}
                            className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                              canAccountantCheck || canDirectorApprove
                                ? 'bg-[var(--teal-soft)] text-[var(--teal)] hover:bg-[var(--teal-soft)]'
                                : 'text-gray-500 hover:text-gray-900 hover:bg-gray-100'
                            }`}
                          >
                            {canAccountantCheck
                              ? 'Kiểm tra'
                              : canDirectorApprove
                              ? 'Xem & Ký'
                              : 'Chi tiết'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
              {filteredList.length > 0 && (
                <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                  <td colSpan={3} className="px-6 py-3.5  tracking-wider text-xs">
                    TỔNG CỘNG ĐỀ NGHỊ THANH TOÁN ({filteredList.length} PHIẾU)
                  </td>
                  <td className="px-6 py-3.5 text-right tabular-nums font-bold text-teal-900 text-sm">
                    {formatVND(filteredList.reduce((s, r) => s + Number(r.amount || 0), 0))} ₫
                  </td>
                  <td colSpan={2} className="px-6 py-3.5 text-right text-xs text-slate-500 font-normal italic">
                    Luồng kiểm soát ngân quỹ & thuế
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      </>
      )}

      {/* MODAL 1: TẠO ĐỀ XUẤT MỚI & UPLOAD CHỨNG TỪ */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-gray-900 bg-opacity-40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-lg w-full border border-slate-100/80 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-gray-900">Tạo Đề Xuất / Tờ Trình Mới</h3>
                <p className="text-xs text-gray-500">
                  Người tạo: {userProfile.full_name} ({userProfile.role_name})
                </p>
              </div>
              <button
                onClick={() => setShowCreateModal(false)}
                className="text-gray-400 hover:text-gray-600"
              >
                <i className="ph ph-x text-xl"></i>
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="p-6 space-y-4 text-sm">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">
                    Mã biểu mẫu *
                  </label>
                  <select
                    value={newForm.prefix}
                    onChange={(e) => {
                      const pref = e.target.value;
                      const reqType = pref === '#TU' ? 'ADVANCE' : pref === '#TT' ? 'PROPOSAL' : 'PAYMENT';
                      setNewForm({ ...newForm, prefix: pref, request_type: reqType });
                    }}
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-brand-500"
                  >
                    <option value="#DNTT">#DNTT - Đề nghị thanh toán</option>
                    <option value="#UNC">#UNC - Ủy nhiệm chi NH</option>
                    <option value="#TU">#TU - Giấy tạm ứng</option>
                    <option value="#TT">#TT - Tờ trình / Báo giá</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">
                    Loại đề xuất *
                  </label>
                  <select
                    value={newForm.request_type}
                    onChange={(e) => setNewForm({ ...newForm, request_type: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                  >
                    <option value="PAYMENT">Đề nghị thanh toán</option>
                    <option value="ADVANCE">Đề nghị tạm ứng</option>
                    <option value="PROPOSAL">Tờ trình / Duyệt báo giá</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">
                    Đơn vị / Trạm xăng
                  </label>
                  <select
                    value={newForm.station_id}
                    onChange={(e) => setNewForm({ ...newForm, station_id: e.target.value })}
                    disabled={Boolean(userProfile.station_id)}
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white disabled:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-brand-500"
                  >
                    <option value="">Khối Văn Phòng / Kinh Doanh</option>
                    {stations.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.station_code} - {st.station_name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Công tắc chọn "Có hóa đơn GTGT hợp lệ thuế?" */}
              <div className="p-3 bg-[var(--teal-soft)]/50 border border-[var(--teal)]/30 rounded-lg">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newForm.is_tax_valid}
                    onChange={(e) => setNewForm({ ...newForm, is_tax_valid: e.target.checked })}
                    className="mt-0.5 w-4 h-4 text-[var(--teal)] rounded border-gray-300 focus:ring-brand-500"
                  />
                  <div>
                    <span className="block text-xs font-bold text-gray-900">
                      Có hóa đơn GTGT hợp lệ thuế? (Gắn cờ kiểm soát thuế TNDN)
                    </span>
                    <span className="block text-[11px] text-gray-600 mt-0.5">
                      {newForm.is_tax_valid
                        ? '✓ Hóa đơn hợp lệ — Khi Phó Giám Đốc duyệt (APPROVED) sẽ tự động hạch toán vào TK 641/642 (Chi phí được trừ tính thuế TNDN).'
                        : '⚠️ Không có hóa đơn hợp lệ — Tự động hạch toán vào TK 6428 (Chi phí nội bộ không được trừ) và loại trừ thuế TNDN.'}
                    </span>
                  </div>
                </label>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Tiêu đề đề nghị *
                </label>
                <input
                  type="text"
                  required
                  value={newForm.title}
                  onChange={(e) => setNewForm({ ...newForm, title: e.target.value })}
                  autoFocus
                  placeholder="VD: Thanh toán chi phí sửa chữa lốc bơm số 2..."
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">
                    Số tiền đề nghị (VNĐ)
                  </label>
                  <CurrencyInput
                    min={0}
                    value={newForm.amount}
                    onChange={(val) => setNewForm({ ...newForm, amount: val })}
                    placeholder="VD: 2.000.000"
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm font-bold focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">
                    Đơn vị / Người thụ hưởng
                  </label>
                  <input
                    type="text"
                    value={newForm.beneficiary_info}
                    onChange={(e) => setNewForm({ ...newForm, beneficiary_info: e.target.value })}
                    placeholder="Tên người nhận / Số TK ngân hàng..."
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Diễn giải chi tiết / Lý do *
                </label>
                <textarea
                  rows={3}
                  required
                  value={newForm.reason}
                  onChange={(e) => setNewForm({ ...newForm, reason: e.target.value })}
                  placeholder="Nêu rõ lý do phát sinh, số hóa đơn kèm theo..."
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Đính kèm Hóa đơn / Chứng từ gốc (Lưu trên bucket `hsp-documents`)
                </label>
                <label className="flex items-center justify-center gap-2 px-4 py-3 border-2 border-dashed border-gray-200 rounded-lg cursor-pointer hover:border-brand-500 hover:bg-[var(--teal-soft)]/30 transition-colors">
                  <i className="ph ph-upload-simple text-lg text-[var(--teal)]"></i>
                  <span className="text-xs text-gray-600 font-medium">
                    {selectedFile ? selectedFile.name : 'Bấm để chọn ảnh chụp hóa đơn hoặc file PDF/Excel'}
                  </span>
                  <input
                    type="file"
                    onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                    className="hidden"
                  />
                </label>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 bg-white border border-gray-200 text-gray-700 rounded-lg text-xs font-medium hover:bg-gray-50"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 bg-[var(--teal)] text-white rounded-lg text-xs font-semibold hover:bg-[var(--teal)] flex items-center gap-1.5"
                >
                  <i className="ph ph-paper-plane-tilt"></i>
                  {submitting ? 'Đang gửi...' : 'Gửi Trình Ký'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: CHI TIẾT TỜ TRÌNH & LỊCH SỬ DUYỆT 4 BƯỚC */}
      {selectedRequest && (
        <div className="fixed inset-0 bg-gray-900 bg-opacity-40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-[var(--radius-md)] max-w-xl w-full border border-gray-100 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-[var(--teal)]">{selectedRequest.request_code}</span>
                  <StatusBadge status={selectedRequest.status} />
                </div>
                <h3 className="text-base font-bold text-gray-900 mt-1">{selectedRequest.title}</h3>
              </div>
              <button
                onClick={() => setSelectedRequest(null)}
                className="text-gray-400 hover:text-gray-600"
              >
                <i className="ph ph-x text-xl"></i>
              </button>
            </div>

            <div className="p-6 space-y-4 text-sm max-h-[75vh] overflow-y-auto">
              {/* Stepper 4 bước trực quan */}
              <div className="grid grid-cols-4 gap-2 bg-gray-50 p-3 rounded-lg border border-gray-100 text-center text-xs">
                <div className="text-green-700 font-semibold">
                  <i className="ph ph-check-circle text-base block mx-auto mb-0.5"></i>
                  1. Khởi tạo
                </div>
                <div
                  className={
                    selectedRequest.status === 'CHECKED' || selectedRequest.status === 'APPROVED'
                      ? 'text-green-700 font-semibold'
                      : 'text-amber-600 font-medium'
                  }
                >
                  <i className="ph ph-magnifying-glass text-base block mx-auto mb-0.5"></i>
                  2. KT Kiểm tra
                </div>
                <div
                  className={
                    selectedRequest.status === 'APPROVED'
                      ? 'text-green-700 font-semibold'
                      : 'text-gray-400'
                  }
                >
                  <i className="ph ph-signature text-base block mx-auto mb-0.5"></i>
                  3. Sếp Duyệt
                </div>
                <div
                  className={
                    selectedRequest.status === 'APPROVED'
                      ? 'text-[var(--teal)] font-semibold'
                      : 'text-gray-400'
                  }
                >
                  <i className="ph ph-printer text-base block mx-auto mb-0.5"></i>
                  4. In Trình Ký
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 bg-white p-3.5 rounded-lg border border-gray-200">
                <div>
                  <p className="text-xs text-gray-500">Người đề nghị</p>
                  <p className="font-semibold text-gray-900">{selectedRequest.requester_name}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-500">Bộ phận / Trạm</p>
                  <p className="font-semibold text-gray-900">{selectedRequest.station_name}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-500">Số tiền đề nghị</p>
                  <p className="font-bold text-[var(--teal)] text-base">
                    {selectedRequest.amount > 0 ? `${formatVND(selectedRequest.amount)} ₫` : '-'}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-gray-500">Thụ hưởng / Nhận tiền</p>
                  <p className="font-medium text-gray-800 text-xs">
                    {selectedRequest.beneficiary_info || selectedRequest.requester_name}
                  </p>
                </div>
              </div>

              {/* Thông tin thuế và hạch toán */}
              <div className="p-3 rounded-lg border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-gray-50">
                <span className="text-gray-600 font-medium">Kiểm soát thuế & Hạch toán Sổ Cái:</span>
                {selectedRequest.is_tax_valid !== false ? (
                  <span className="inline-flex items-center gap-1 text-green-800 bg-green-100 border border-green-300 px-2 py-0.5 rounded font-bold">
                    <i className="ph ph-check-circle"></i> Có HĐ GTGT hợp lệ → Hạch toán TK {selectedRequest.station_id ? '641' : '642'} (Được trừ thuế TNDN)
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-amber-800 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded font-bold">
                    <i className="ph ph-warning-circle"></i> Chi phí nội bộ không HĐ → Hạch toán TK 6428 (Loại trừ thuế TNDN)
                  </span>
                )}
              </div>

              <div>
                <p className="text-xs font-medium text-gray-500 mb-1">Nội dung giải trình:</p>
                <p className="text-gray-700 bg-gray-50 border border-gray-200 rounded-lg p-3">
                  {selectedRequest.reason}
                </p>
              </div>

              {/* File đính kèm (Signed URL từ Private Storage erp-attachments) */}
              <div className="flex items-center justify-between gap-3 bg-[var(--teal-soft)]/60 border border-[var(--teal)]/30 rounded-lg px-3.5 py-2.5">
                <div className="flex items-center gap-2 text-[var(--teal)] text-xs font-medium min-w-0">
                  <i className="ph ph-file-text text-lg text-[var(--teal)] shrink-0"></i>
                  <span className="truncate">
                    Chứng từ gốc: {selectedRequest.attachment_name || 'Chưa đính kèm tệp'}
                  </span>
                </div>
                {(selectedRequest.attachment_path || selectedRequest.attachment_url) ? (
                  <PrivateAttachmentPreview
                    storagePath={selectedRequest.attachment_path || selectedRequest.attachment_url}
                    fileName={selectedRequest.attachment_name}
                    label="Xem chứng từ gốc"
                  />
                ) : (
                  <span className="text-xs text-[var(--mute)]">Không có tệp</span>
                )}
              </div>

              {/* Lịch sử ký duyệt (Audit Trail từ cột approvals JSONB) */}
              <div>
                <p className="text-xs font-semibold text-gray-500 tracking-wider mb-2">
                  Lịch sử kiểm tra & ký duyệt (1 chiều)
                </p>
                {(!selectedRequest.approvals || selectedRequest.approvals.length === 0) ? (
                  <p className="text-xs text-gray-400 italic bg-gray-50 p-3 rounded-lg border border-gray-100">
                    Đang chờ Phòng Kế Toán kiểm tra hoặc Giám đốc phê duyệt chứng từ.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {selectedRequest.approvals.map((log, idx) => (
                      <div
                        key={log.id || idx}
                        className="flex items-start justify-between bg-gray-50 border border-gray-100 rounded-lg p-3 text-xs"
                      >
                        <div>
                          <span className="font-semibold text-gray-900">
                            {log.approver_name}
                            {log.approver_role ? ` (${log.approver_role})` : ''}
                          </span>
                          <p className="text-gray-600 mt-0.5">{log.note}</p>
                        </div>
                        <div className="text-right shrink-0 ml-4">
                          <span className="font-semibold text-[var(--teal)]">{log.action_status}</span>
                          <p className="text-gray-400 text-[11px]">{formatApprovalTime(log.acted_at)}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Cảnh báo Maker-Checker nếu người đang xem chính là người lập phiếu */}
              {['PENDING', 'CHECKED'].includes(selectedRequest.status) &&
                ['DIRECTOR', 'ACCOUNTANT'].includes(userProfile?.role_code) &&
                String(selectedRequest.created_by || '') === String(userProfile?.id || '') && (
                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium">
                    Nguyên tắc Maker-Checker: Bạn là người lập phiếu này nên không thể tự kiểm tra hoặc tự phê duyệt.
                  </div>
                )}

              {/* Ô nhập ghi chú khi Kế toán hoặc Giám đốc thao tác hợp lệ */}
              {(canActorCheckRequest(selectedRequest, userProfile) ||
                canActorApproveRequestAdaptive(selectedRequest, userProfile)) && (
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">
                    Ghi chú kiểm tra / phê duyệt:
                  </label>
                  <input
                    type="text"
                    value={approvalNote}
                    onChange={(e) => setApprovalNote(e.target.value)}
                    placeholder="Nhập ý kiến kiểm tra chứng từ hoặc chỉ đạo..."
                    className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </div>
              )}
            </div>

            <div className="px-6 py-4 bg-gray-50 border-t border-gray-100 flex flex-wrap items-center justify-end gap-2">
              {selectedRequest.status === 'APPROVED' && selectedRequest.amount > 0 && (
                <button
                  onClick={() => {
                    const reqToPrint = selectedRequest;
                    setSelectedRequest(null);
                    setPrintVoucherRequest(reqToPrint);
                  }}
                  className="px-4 py-2 bg-[var(--teal)] text-white rounded-lg text-xs font-semibold hover:bg-[var(--teal)] flex items-center gap-1.5 mr-auto"
                >
                  <i className="ph ph-printer"></i> Xem trước mẫu in trình ký
                </button>
              )}

              {canActorCheckRequest(selectedRequest, userProfile) && (
                <>
                  <button
                    onClick={() => handleAction('REJECTED')}
                    className="px-3.5 py-2 bg-white border border-red-200 text-red-600 rounded-lg text-xs font-semibold hover:bg-red-50"
                  >
                    Từ chối
                  </button>
                  <button
                    onClick={() => handleAction('CHECKED')}
                    className="px-4 py-2 bg-[var(--teal)] text-white rounded-lg text-xs font-semibold hover:bg-[var(--teal)] flex items-center gap-1.5"
                  >
                    <i className="ph ph-check"></i> Xác nhận Đã Kiểm Tra (CHECKED)
                  </button>
                </>
              )}

              {canActorApproveRequestAdaptive(selectedRequest, userProfile) && (
                  <>
                    <button
                      onClick={() => handleAction('REJECTED')}
                      className="px-3.5 py-2 bg-white border border-red-200 text-red-600 rounded-lg text-xs font-semibold hover:bg-red-50"
                    >
                      Từ chối
                    </button>
                    <button
                      onClick={() => handleAction('APPROVED')}
                      className="px-4 py-2 bg-green-600 text-white rounded-lg text-xs font-semibold hover:bg-green-700 flex items-center gap-1.5"
                    >
                      <i className="ph ph-signature"></i> Phê Duyệt Chi (APPROVED)
                    </button>
                  </>
                )}

              <button
                onClick={() => setSelectedRequest(null)}
                className="px-4 py-2 bg-white border border-gray-200 text-gray-700 rounded-lg text-xs font-medium hover:bg-gray-100"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: BẢN IN TRÌNH KÝ CHUẨN THÔNG TƯ 99/2025/TT-BTC */}
      {printVoucherRequest && (() => {
        const isAdvance =
          printVoucherRequest.request_type === 'ADVANCE' ||
          (printVoucherRequest.request_code || '').toUpperCase().startsWith('#TU') ||
          (printVoucherRequest.request_code || '').toUpperCase().startsWith('TU-');
        const voucherTitle = isAdvance ? 'GIẤY ĐỀ NGHỊ TẠM ỨNG' : 'GIẤY ĐỀ NGHỊ THANH TOÁN';
        const voucherCodeTT = isAdvance ? 'Mẫu số 03 - TT' : 'Mẫu số 04 - TT';
        const chiefAccountant = systemConfig?.companyLegal?.signatories?.chiefAccountant || '';
        const directorName = systemConfig?.companyLegal?.signatories?.director || '';
        const amountWords = numberToVietnameseWords
          ? numberToVietnameseWords(printVoucherRequest.amount)
          : docSoThanhChu(printVoucherRequest.amount);

        const linkedVoucher = Array.isArray(voucherVault)
          ? voucherVault.find(
              (v) =>
                v.origin_id === printVoucherRequest.id ||
                v.ref_id === printVoucherRequest.id ||
                v.request_id === printVoucherRequest.id ||
                (v.ref_no && v.ref_no.includes(printVoucherRequest.request_code)) ||
                (printVoucherRequest.voucher_no && v.voucher_no === printVoucherRequest.voucher_no) ||
                (v.title && v.title.includes(printVoucherRequest.request_code))
            )
          : null;

        const effectiveVoucherNo = linkedVoucher?.voucher_no || printVoucherRequest.voucher_no;

        return (
          <div className="fixed inset-0 bg-gray-900 bg-opacity-50 z-50 flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-white rounded-[var(--radius-lg)] max-w-2xl w-full border border-gray-200 overflow-hidden my-8">
              {/* Thanh công cụ trên cùng (Không in) */}
              <div className="no-print px-6 py-3.5 bg-gray-900 text-white flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-medium">
                  <i className="ph ph-printer text-lg text-brand-400"></i>
                  <span>Xem trước mẫu in trình ký chuẩn Thông tư 99/2025/TT-BTC</span>
                </div>
                <div className="flex items-center gap-2">
                  {effectiveVoucherNo && (
                    <button
                      type="button"
                      onClick={() => setPreviewVoucherNo(effectiveVoucherNo)}
                      className="px-3 py-1.5 bg-teal-600 hover:bg-teal-500 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors"
                      title="Mở xem chứng từ kế toán liên kết trong kho chứng từ"
                    >
                      <i className="ph ph-file-text"></i> Mở {effectiveVoucherNo.startsWith('PC') ? 'Phiếu Chi' : 'Giấy Báo Nợ'} ({effectiveVoucherNo})
                    </button>
                  )}
                  <button
                    onClick={handlePrintNow}
                    className="px-3.5 py-1.5 bg-[var(--teal)] hover:bg-brand-500 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5"
                  >
                    <i className="ph ph-printer"></i> In trình ký / Xuất PDF
                  </button>
                  <button
                    onClick={() => setPrintVoucherRequest(null)}
                    className="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded-lg text-xs"
                  >
                    Đóng
                  </button>
                </div>
              </div>

              {/* Vùng nội dung Tờ trình ký chuẩn A4 */}
              <div id="printable-voucher-area" className="p-8 text-gray-900 bg-white font-serif">
                {/* Header chuẩn Thông tư 99 với Logo & MST công ty */}
                <PrintCompanyHeader
                  voucherCode={voucherCodeTT}
                  legalRef="Thông tư 99/2025/TT-BTC"
                  dateStr={new Date(printVoucherRequest.created_at).toLocaleDateString('vi-VN')}
                  scope={printVoucherRequest.station_name}
                  className="mb-4"
                />

                {/* Tiêu đề Phiếu */}
                <div className="text-center my-6">
                  <h1 className="text-xl font-bold uppercase tracking-wider text-gray-900">
                    {voucherTitle}
                  </h1>
                  <p className="text-xs text-gray-500 italic mt-0.5">
                    (Ban hành theo Thông tư số 99/2025/TT-BTC & Quy chế tài chính nội bộ)
                  </p>
                  <p className="text-xs text-gray-600 mt-1">
                    Số phiếu: <span className="font-semibold text-gray-900">{printVoucherRequest.request_code}</span> • Ngày lập: {new Date(printVoucherRequest.created_at).toLocaleDateString('vi-VN')}
                  </p>
                </div>

                {/* Thông tin chi tiết */}
                <div className="space-y-3 text-sm border border-gray-300 rounded-xl p-5 mb-6 font-sans">
                  <div className="grid grid-cols-3 gap-2">
                    <span className="text-gray-600 font-medium">Kính gửi:</span>
                    <span className="col-span-2 font-semibold text-gray-900">
                      Ban Giám đốc & Phòng Kế toán - Tài chính Công ty
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <span className="text-gray-600 font-medium">Người đề nghị:</span>
                    <span className="col-span-2 font-semibold text-gray-900">
                      {printVoucherRequest.requester_name} — Đơn vị: {printVoucherRequest.station_name}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <span className="text-gray-600 font-medium">Đơn vị / Người thụ hưởng:</span>
                    <span className="col-span-2 font-semibold text-gray-900">
                      {printVoucherRequest.beneficiary_info || printVoucherRequest.requester_name}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <span className="text-gray-600 font-medium">Nội dung đề nghị:</span>
                    <span className="col-span-2 text-gray-900">
                      {printVoucherRequest.title} — {printVoucherRequest.reason}
                    </span>
                  </div>

                  {isAdvance && (
                    <div className="grid grid-cols-3 gap-2 bg-amber-50/50 p-2 rounded-lg border border-amber-200/50">
                      <span className="text-amber-800 font-medium">Thời hạn hoàn ứng dự kiến:</span>
                      <span className="col-span-2 font-semibold text-amber-900">
                        {printVoucherRequest.settlement_deadline || 'Trong vòng 15 ngày kể từ ngày nhận tiền hoặc sau khi hoàn thành nhiệm vụ'}
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-dashed border-gray-200">
                    <span className="text-gray-600 font-medium">Số tiền bằng số:</span>
                    <span className="col-span-2 text-base font-bold text-gray-900 tabular-nums">
                      {formatVND(printVoucherRequest.amount)} VNĐ
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <span className="text-gray-600 font-medium">Số tiền bằng chữ:</span>
                    <span className="col-span-2 font-semibold italic text-gray-900">
                      {amountWords}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <span className="text-gray-600 font-medium">Chứng từ gốc kèm theo:</span>
                    <span className="col-span-2 text-xs text-gray-700 font-medium">
                      {printVoucherRequest.attachment_name || 'Hóa đơn GTGT, Phiếu xuất kho / Tờ trình đã số hóa trên E-Office'}
                    </span>
                  </div>
                </div>

                {/* Khung 3 chữ ký chuẩn Thông tư 99 (Chừa khoảng trống ký tay & đóng dấu thực tế) */}
                <div className="grid grid-cols-3 gap-4 text-center text-xs pt-4 font-sans border-t border-gray-200 break-inside-avoid">
                  <div>
                    <p className="font-bold uppercase text-gray-900">Người Đề Nghị</p>
                    <p className="text-[11px] text-gray-500 italic">(Ký, họ tên)</p>
                    <div className="h-24" />
                  </div>

                  <div>
                    <p className="font-bold uppercase text-gray-900">Kế Toán Trưởng</p>
                    <p className="text-[11px] text-gray-500 italic">(Ký, họ tên)</p>
                    <div className="h-24" />
                  </div>

                  <div>
                    <p className="font-bold uppercase text-gray-900">Giám Đốc</p>
                    <p className="text-[11px] text-gray-500 italic">(Ký, họ tên, đóng dấu)</p>
                    <div className="h-24" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Modal Xem trước Phiếu chi / Giấy báo nợ liên kết */}
      {previewVoucherNo && (
        <VoucherPreviewModal
          isOpen={Boolean(previewVoucherNo)}
          onClose={() => setPreviewVoucherNo(null)}
          voucherNo={previewVoucherNo}
        />
      )}

      {/* Modal Mở khóa sửa chứng từ */}
      <DocumentUnlockModal
        isOpen={Boolean(unlockingDoc)}
        docInfo={unlockingDoc}
        onClose={() => setUnlockingDoc(null)}
        onConfirm={(reason) => {
          if (!unlockingDoc) return;
          const res = unlockDocument(unlockingDoc.collection, unlockingDoc.id, reason, userProfile);
          if (res?.success) {
            setUnlockingDoc(null);
          } else {
            notifyUiError(res?.message || 'Có lỗi xảy ra khi mở khóa chứng từ.');
          }
        }}
      />

      {/* =========================================================================
          MODAL: GIẤY THANH TOÁN TIỀN TẠM ỨNG (MẪU 04-TT / TT99)
         ========================================================================= */}
      {settlingRequest && (() => {
        const advAmount = Number(settlingRequest.amount || 0);
        const totalSpent = settleSpentItems.reduce((acc, it) => acc + Number(it.amount || 0), 0);
        const diff = advAmount - totalSpent;

        const handleAddItem = () => {
          setSettleSpentItems((prev) => [
            ...prev,
            { id: Date.now(), invoice_ref: '', description: '', expense_account: settlingRequest.station_id ? '641' : '642', amount: '' },
          ]);
        };

        const handleRemoveItem = (idx) => {
          if (settleSpentItems.length <= 1) return;
          setSettleSpentItems((prev) => prev.filter((_, i) => i !== idx));
        };

        const handleItemChange = (idx, field, val) => {
          setSettleSpentItems((prev) =>
            prev.map((item, i) => (i === idx ? { ...item, [field]: val } : item))
          );
        };

        const handleSubmitSettlement = async (e) => {
          e.preventDefault();
          const validItems = settleSpentItems.filter((i) => Number(i.amount || 0) > 0);
          if (validItems.length === 0) {
            notifyUiError('Vui lòng nhập ít nhất một khoản chi thực tế.');
            return;
          }
          const res = await settleAdvanceRequest(
            {
              requestId: settlingRequest.id,
              spentItems: validItems,
              refundDestination: settleRefundDest,
              excessPaySource: settleExcessSource,
              notes: settleNotes,
            },
            userProfile
          );
          if (res?.success) {
            notifyUiSuccess(`${res.message} (Mã chứng từ: ${res.settlementNo})`);
            setSettlingRequest(null);
          } else {
            notifyUiError(res?.message || 'Có lỗi xảy ra khi hoàn ứng.');
          }
        };

        return (
          <div className="fixed inset-0 bg-gray-900 bg-opacity-60 z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-[var(--radius-lg)] max-w-3xl w-full border border-gray-200 overflow-hidden flex flex-col max-h-[90vh]">
              {/* Modal Header */}
              <div className="px-6 py-4 bg-gray-900 text-white flex items-center justify-between">
                <div>
                  <span className="text-xs text-teal-400 font-bold  tracking-wider">
                    Mẫu 04-TT &bull; Thông Tư 99/2025/TT-BTC
                  </span>
                  <h3 className="text-base font-bold text-white flex items-center gap-2">
                    <i className="ph ph-receipt text-teal-400"></i>
                    Giấy Thanh Toán Tiền Tạm Ứng (Tất Toán TK 141)
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setSettlingRequest(null)}
                  className="text-gray-400 hover:text-white transition-colors"
                >
                  <i className="ph ph-x text-xl"></i>
                </button>
              </div>

              {/* Modal Body */}
              <form onSubmit={handleSubmitSettlement} className="p-6 overflow-y-auto space-y-4 text-xs flex-1">
                {/* Thông tin phiếu tạm ứng gốc */}
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <span className="text-slate-500 block text-[11px]">Người nhận tạm ứng</span>
                    <span className="font-bold text-slate-900 text-sm">{settlingRequest.requester_name}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[11px]">Mã đề nghị tạm ứng</span>
                    <span className="font-mono font-bold text-teal-700 text-sm">{settlingRequest.request_code}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[11px]">Số tiền đã tạm ứng (TK 141)</span>
                    <span className="font-bold text-amber-700 text-sm tabular-nums">
                      {formatVND(advAmount)} ₫
                    </span>
                  </div>
                </div>

                {/* Bảng kê các khoản thực chi */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="font-bold text-gray-800  text-xs flex items-center gap-1.5">
                      <i className="ph ph-list-numbers text-teal-600"></i>
                      Bảng Kê Chi Tiết Các Khoản Thực Chi Có Hóa Đơn / Chứng Từ Gốc
                    </label>
                    <button
                      type="button"
                      onClick={handleAddItem}
                      className="px-2.5 py-1 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 rounded-lg text-xs font-bold transition-colors flex items-center gap-1"
                    >
                      <i className="ph ph-plus"></i> Thêm khoản chi
                    </button>
                  </div>

                  <div className="border border-gray-200 rounded-[var(--radius-md)] overflow-hidden">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                          <th className="p-2.5 text-center w-10">STT</th>
                          <th className="p-2.5 w-32">Số HĐ / CTừ</th>
                          <th className="p-2.5">Diễn giải nội dung chi</th>
                          <th className="p-2.5 w-24">TK Nợ</th>
                          <th className="p-2.5 text-right w-36">Số tiền (VNĐ)</th>
                          <th className="p-2.5 text-center w-10"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {settleSpentItems.map((item, idx) => (
                          <tr key={item.id || idx} className="hover:bg-slate-50/50">
                            <td className="p-2 text-center text-slate-500 font-bold">{idx + 1}</td>
                            <td className="p-2">
                              <input
                                type="text"
                                placeholder="HĐ/PT/HĐĐT"
                                value={item.invoice_ref || ''}
                                onChange={(e) => handleItemChange(idx, 'invoice_ref', e.target.value)}
                                className="w-full px-2 py-1 border border-gray-200 rounded font-mono text-xs"
                              />
                            </td>
                            <td className="p-2">
                              <input
                                type="text"
                                required
                                placeholder="Nội dung chi phí cụ thể..."
                                value={item.description || ''}
                                onChange={(e) => handleItemChange(idx, 'description', e.target.value)}
                                className="w-full px-2 py-1 border border-gray-200 rounded font-medium text-xs"
                              />
                            </td>
                            <td className="p-2">
                              <select
                                required
                                value={item.expense_account || ''}
                                onChange={(e) => handleItemChange(idx, 'expense_account', e.target.value)}
                                className="w-full px-2 py-1 border border-gray-200 rounded font-mono font-bold text-xs"
                              >
                                <option value="">-- Chọn TK --</option>
                                <option value="641">641 (Trạm)</option>
                                <option value="642">642 (VP)</option>
                                <option value="153">153 (CCDC)</option>
                                <option value="1331">1331 (VAT)</option>
                              </select>
                            </td>
                            <td className="p-2 text-right">
                              <CurrencyInput
                                required
                                placeholder="0"
                                value={item.amount}
                                onChange={(val) => handleItemChange(idx, 'amount', val)}
                                className="w-full px-2 py-1 border border-gray-200 rounded font-bold text-xs text-slate-900"
                              />
                            </td>
                            <td className="p-2 text-center">
                              {settleSpentItems.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => handleRemoveItem(idx)}
                                  className="text-slate-400 hover:text-red-600 transition-colors"
                                >
                                  <i className="ph ph-trash text-base"></i>
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Thanh tính toán chênh lệch & Xử lý hoàn tiền / chi bù */}
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div className="p-2.5 bg-white rounded-lg border border-slate-200">
                      <span className="text-slate-500 block text-[11px]">I. Số tiền tạm ứng:</span>
                      <span className="font-bold text-amber-800 text-sm tabular-nums">
                        {formatVND(advAmount)} ₫
                      </span>
                    </div>
                    <div className="p-2.5 bg-white rounded-lg border border-slate-200">
                      <span className="text-slate-500 block text-[11px]">II. Tổng số tiền thực chi:</span>
                      <span className="font-bold text-slate-900 text-sm tabular-nums">
                        {formatVND(totalSpent)} ₫
                      </span>
                    </div>
                    <div className={`p-2.5 rounded-lg border ${
                      diff > 0
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : diff < 0
                        ? 'bg-rose-50 border-rose-200 text-rose-900'
                        : 'bg-teal-50 border-teal-200 text-teal-900'
                    }`}>
                      <span className="block text-[11px] font-medium">
                        III. Chênh lệch ({diff > 0 ? 'Thừa nộp lại' : diff < 0 ? 'Thiếu chi bù' : 'Vừa đủ'}):
                      </span>
                      <span className="font-bold text-sm tabular-nums">
                        {diff > 0 ? `+${formatVND(diff)} ₫` : diff < 0 ? `-${formatVND(Math.abs(diff))} ₫` : '0 ₫'}
                      </span>
                    </div>
                  </div>

                  {/* Kịch bản xử lý dòng tiền chênh lệch */}
                  {diff > 0 && (
                    <div className="p-3 bg-emerald-50/80 border border-emerald-300 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                      <div>
                        <span className="font-bold text-emerald-900 block">
                          ✓ Tiền tạm ứng còn thừa {formatVND(diff)} ₫ cần thu hồi nộp lại:
                        </span>
                        <span className="text-emerald-800 text-[11px]">
                          Tự động sinh Phiếu Thu / Báo Có (Bút toán: Nợ 1111-VP / Có 141) để tất toán số dư TK 141 về 0.
                        </span>
                      </div>
                      <div className="shrink-0 flex items-center gap-2">
                        <span className="text-emerald-900 font-semibold text-[11px]">Nộp về:</span>
                        <select
                          value={settleRefundDest}
                          onChange={(e) => setSettleRefundDest(e.target.value)}
                          className="px-2.5 py-1.5 bg-white border border-emerald-300 rounded-lg font-bold text-emerald-900 text-xs"
                        >
                          <option value="1111-VP">Quỹ tiền mặt VP (1111-VP)</option>
                          {(Array.isArray(systemConfig?.bankAccounts) && systemConfig.bankAccounts.length > 0
                            ? systemConfig.bankAccounts
                            : [
                                { sub_account: '1121-SHB', bank_name: 'Shinhan Bank' },
                                { sub_account: '1121-ACB', bank_name: 'ACB' },
                                { sub_account: '1121-MB', bank_name: 'MB Bank' },
                              ]
                          ).map((b) => {
                            const acc = b.sub_account || b.account_code || '1121';
                            return (
                              <option key={acc} value={acc}>
                                {b.bank_name || acc} ({acc})
                              </option>
                            );
                          })}
                        </select>
                      </div>
                    </div>
                  )}

                  {diff < 0 && (
                    <div className="p-3 bg-rose-50/80 border border-rose-300 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                      <div>
                        <span className="font-bold text-rose-900 block">
                          ⚠️ Thực chi vượt tiền tạm ứng {formatVND(Math.abs(diff))} ₫ cần chi bổ sung cho nhân viên:
                        </span>
                        <span className="text-rose-800 text-[11px]">
                          Tự động sinh Phiếu Chi / Báo Nợ (Bút toán: Nợ 641/642 / Có 1111-VP) thanh toán phần chênh lệch.
                        </span>
                      </div>
                      <div className="shrink-0 flex items-center gap-2">
                        <span className="text-rose-900 font-semibold text-[11px]">Nguồn chi bù:</span>
                        <select
                          value={settleExcessSource}
                          onChange={(e) => setSettleExcessSource(e.target.value)}
                          className="px-2.5 py-1.5 bg-white border border-rose-300 rounded-lg font-bold text-rose-900 text-xs"
                        >
                          <option value="1111-VP">Quỹ tiền mặt VP (1111-VP)</option>
                          {(Array.isArray(systemConfig?.bankAccounts) && systemConfig.bankAccounts.length > 0
                            ? systemConfig.bankAccounts
                            : [
                                { sub_account: '1121-SHB', bank_name: 'Shinhan Bank' },
                                { sub_account: '1121-ACB', bank_name: 'ACB' },
                                { sub_account: '1121-MB', bank_name: 'MB Bank' },
                              ]
                          ).map((b) => {
                            const acc = b.sub_account || b.account_code || '1121';
                            return (
                              <option key={acc} value={acc}>
                                {b.bank_name || acc} ({acc})
                              </option>
                            );
                          })}
                        </select>
                      </div>
                    </div>
                  )}

                  {diff === 0 && (
                    <div className="p-2.5 bg-teal-50 border border-teal-200 rounded-lg text-teal-800 text-xs font-semibold flex items-center gap-2">
                      <i className="ph ph-check-circle text-base text-teal-600"></i>
                      <span>Số tiền thực chi khớp chính xác 100% với số tiền đã tạm ứng. Số dư TK 141 được tất toán hoàn toàn về 0!</span>
                    </div>
                  )}

                  <div>
                    <label className="block text-slate-700 font-semibold mb-1 text-[11px]">
                      Ghi chú quyết toán hoàn ứng:
                    </label>
                    <input
                      type="text"
                      value={settleNotes}
                      onChange={(e) => setSettleNotes(e.target.value)}
                      placeholder="Ghi chú thêm về đợt quyết toán..."
                      className="w-full px-3 py-1.5 border border-slate-200 rounded-lg bg-white text-xs"
                    />
                  </div>
                </div>

                {/* Footer Buttons */}
                <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
                  <button
                    type="button"
                    onClick={() => setSettlingRequest(null)}
                    className="px-4 py-2 border border-gray-200 rounded-[var(--radius-md)] text-xs font-semibold text-gray-700 hover:bg-gray-50"
                  >
                    Hủy bỏ
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-all"
                  >
                    <i className="ph ph-check-circle"></i>
                    Xác Nhận & Hoàn Tất Quyết Toán Tạm Ứng
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* =========================================================================
          MODAL IN A4: MẪU 04-TT (GIẤY THANH TOÁN TIỀN TẠM ỨNG CHUẨN TT99/2025/TT-BTC)
         ========================================================================= */}
      {printMau04TTRequest && (() => {
        const req = printMau04TTRequest;
        const advAmount = Number(req.amount || 0);
        const spentItems = req.settlement_items || [
          { item_name: req.title || 'Chi phí hoạt động', invoice_ref: req.request_code, amount: advAmount, debit_account: req.station_id ? '641' : '642' },
        ];
        const totalSpent = spentItems.reduce((acc, it) => acc + Number(it.amount || 0), 0);
        const diff = advAmount - totalSpent;

        const directorName = systemConfig?.companyLegal?.signatories?.director || systemConfig?.companyInfo?.director || '';
        const chiefAccountant = systemConfig?.companyLegal?.signatories?.chiefAccountant || systemConfig?.companyInfo?.chief_accountant || '';
        const cashierName = systemConfig?.companyLegal?.signatories?.treasurer || '';

        return (
          <div className="fixed inset-0 bg-gray-900 bg-opacity-70 z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-[var(--radius-lg)] max-w-3xl w-full border border-gray-200 overflow-hidden flex flex-col max-h-[92vh]">
              {/* Top Action Bar */}
              <div className="px-6 py-3.5 bg-gray-900 text-white flex items-center justify-between no-print">
                <div className="flex items-center gap-2">
                  <i className="ph ph-printer text-teal-400 text-lg"></i>
                  <span className="font-bold text-sm">
                    In Giấy Thanh Toán Tiền Tạm Ứng (Mẫu 04 - TT / TT 99/2025/TT-BTC)
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="px-3.5 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors"
                  >
                    <i className="ph ph-printer"></i> In Ngay (Ctrl + P)
                  </button>
                  <button
                    type="button"
                    onClick={() => setPrintMau04TTRequest(null)}
                    className="text-gray-300 hover:text-white"
                  >
                    <i className="ph ph-x text-xl"></i>
                  </button>
                </div>
              </div>

              {/* Printable Document Body */}
              <div className="p-8 overflow-y-auto space-y-5 bg-white text-gray-900 text-xs font-serif" id="mau-04tt-print">
                {/* Header Tiêu Thức */}
                <div className="flex justify-between items-start border-b border-gray-200 pb-4">
                  <div>
                    <h3 className="font-bold uppercase text-sm tracking-wide text-gray-900">
                      {systemConfig?.companyLegal?.companyName || systemConfig?.companyLegal?.shortName || 'DOANH NGHIỆP KINH DOANH XĂNG DẦU'}
                    </h3>
                    {systemConfig?.companyLegal?.address && (
                      <p className="text-[11px] text-gray-600">
                        Địa chỉ: {systemConfig.companyLegal.address}
                      </p>
                    )}
                    {systemConfig?.companyLegal?.taxCode && (
                      <p className="text-[11px] text-gray-600 font-mono">
                        Mã số thuế: {systemConfig.companyLegal.taxCode}
                      </p>
                    )}
                  </div>
                  <div className="text-right">
                    <span className="font-bold text-xs block uppercase">Mẫu số 04 - TT</span>
                    <span className="text-[10px] text-gray-500 block italic leading-tight max-w-[200px]">
                      (Ban hành theo Thông tư số 99/2025/TT-BTC ngày 24/10/2025 của Bộ Tài chính)
                    </span>
                    <span className="font-mono text-xs font-bold text-teal-800 block mt-1">
                      Số: {req.settlement_no || `QTTU-${req.request_code?.replace('#', '')}`}
                    </span>
                  </div>
                </div>

                {/* Tiêu đề Giấy Thanh Toán */}
                <div className="text-center space-y-1">
                  <h2 className="text-base font-bold uppercase tracking-wider text-gray-900">
                    GIẤY THANH TOÁN TIỀN TẠM ỨNG
                  </h2>
                  <p className="text-[11px] text-gray-500 italic">
                    Ngày {new Date(req.settled_at || Date.now()).getDate()} tháng{' '}
                    {new Date(req.settled_at || Date.now()).getMonth() + 1} năm{' '}
                    {new Date(req.settled_at || Date.now()).getFullYear()}
                  </p>
                </div>

                {/* Thông tin nhân viên & chứng từ */}
                <div className="space-y-1.5 text-xs text-gray-800 leading-relaxed">
                  <div className="flex justify-between">
                    <span>- Họ và tên người thanh toán: <b>{req.requester_name}</b></span>
                    <span>- Bộ phận (hoặc Trạm): <b>{req.station_name || systemConfig?.companyLegal?.shortName || 'Văn phòng'}</b></span>
                  </div>
                  <div>
                    - Số tiền tạm ứng theo Giấy đề nghị số: <b className="font-mono">{req.request_code}</b>
                    {' '}ngày <b>{new Date(req.created_at || Date.now()).toLocaleDateString('vi-VN')}</b>
                    {' '}là: <b className="font-mono">{formatVND(advAmount)} ₫</b>
                  </div>
                  <div>
                    - Bằng chữ: <i>{docSoThanhChu(advAmount)}</i>
                  </div>
                </div>

                {/* Bảng Kê Thanh Toán Chi Tiết */}
                <table className="w-full text-left border-collapse border border-gray-400 text-xs">
                  <thead>
                    <tr className="bg-gray-100 text-gray-800 font-bold text-center border-b border-gray-400">
                      <th className="border border-gray-400 p-2 w-10">STT</th>
                      <th className="border border-gray-400 p-2">Diễn giải nội dung các khoản chi</th>
                      <th className="border border-gray-400 p-2 w-28">Số chứng từ gốc</th>
                      <th className="border border-gray-400 p-2 w-20">TK Nợ</th>
                      <th className="border border-gray-400 p-2 text-right w-32">Số tiền</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="font-bold bg-gray-50">
                      <td className="border border-gray-400 p-1.5 text-center">I</td>
                      <td colSpan={3} className="border border-gray-400 p-1.5 uppercase">
                        Số tiền đã tạm ứng
                      </td>
                      <td className="border border-gray-400 p-1.5 text-right font-mono">
                        {formatVND(advAmount)}
                      </td>
                    </tr>
                    <tr className="font-bold bg-gray-50">
                      <td className="border border-gray-400 p-1.5 text-center">II</td>
                      <td colSpan={3} className="border border-gray-400 p-1.5 uppercase">
                        Số tiền đã thực chi theo chứng từ gốc
                      </td>
                      <td className="border border-gray-400 p-1.5 text-right font-mono">
                        {formatVND(totalSpent)}
                      </td>
                    </tr>
                    {spentItems.map((it, idx) => (
                      <tr key={idx}>
                        <td className="border border-gray-400 p-1.5 text-center text-gray-500">{idx + 1}</td>
                        <td className="border border-gray-400 p-1.5">{it.item_name || it.description}</td>
                        <td className="border border-gray-400 p-1.5 text-center font-mono">{it.invoice_ref || '-'}</td>
                        <td className="border border-gray-400 p-1.5 text-center font-mono font-bold">{it.debit_account || it.expense_account || 'Chưa chọn TK'}</td>
                        <td className="border border-gray-400 p-1.5 text-right font-mono font-semibold">{formatVND(it.amount)}</td>
                      </tr>
                    ))}
                    <tr className="font-bold bg-gray-50">
                      <td className="border border-gray-400 p-1.5 text-center">III</td>
                      <td colSpan={3} className="border border-gray-400 p-1.5 uppercase">
                        Chênh lệch (I - II)
                      </td>
                      <td className="border border-gray-400 p-1.5 text-right font-mono">
                        {diff > 0 ? `+${formatVND(diff)}` : diff < 0 ? `-${formatVND(Math.abs(diff))}` : '0'}
                      </td>
                    </tr>
                  </tbody>
                </table>

                {/* Kết luận số tiền nộp lại / chi bù */}
                <div className="space-y-1 text-xs">
                  <div>
                    1. Số tạm ứng chi không hết phải nộp lại quỹ (TK 1111-VP):{' '}
                    <b>{diff > 0 ? `${formatVND(diff)} ₫` : '0 ₫'}</b>
                    {diff > 0 && <span> (Bằng chữ: <i>{docSoThanhChu(diff)}</i>)</span>}
                  </div>
                  <div>
                    2. Chi quá số tạm ứng được thanh toán thêm (TK 1111-VP / 1121):{' '}
                    <b>{diff < 0 ? `${formatVND(Math.abs(diff))} ₫` : '0 ₫'}</b>
                    {diff < 0 && <span> (Bằng chữ: <i>{docSoThanhChu(Math.abs(diff))}</i>)</span>}
                  </div>
                  <div>
                    3. Trạng thái tài khoản 141 sau quyết toán: <b className="text-teal-800">Đã tất toán (Dư nợ = 0 đồng)</b>
                  </div>
                </div>

                {/* 4 Chữ ký theo Thông tư 99/2025/TT-BTC */}
                <div className="grid grid-cols-4 gap-4 pt-6 text-center text-xs break-inside-avoid">
                  <div>
                    <p className="font-bold uppercase">Người Thanh Toán</p>
                    <p className="text-[11px] italic text-gray-500">(Ký, họ tên)</p>
                    <div className="h-20" />
                  </div>
                  <div>
                    <p className="font-bold uppercase">Kế Toán Trưởng</p>
                    <p className="text-[11px] italic text-gray-500">(Ký, họ tên)</p>
                    <div className="h-20" />
                  </div>
                  <div>
                    <p className="font-bold uppercase">Thủ Quỹ</p>
                    <p className="text-[11px] italic text-gray-500">(Ký, họ tên)</p>
                    <div className="h-20" />
                  </div>
                  <div>
                    <p className="font-bold uppercase">Giám Đốc</p>
                    <p className="text-[11px] italic text-gray-500">(Ký, họ tên, đóng dấu)</p>
                    <div className="h-20" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
      {dnttPrintRequest && (
        <ProcurementPrintModal
          docType="PAYMENT_REQUEST"
          record={dnttPrintRequest}
          companyLegal={systemConfig?.companyLegal}
          onClose={() => setDnttPrintRequest(null)}
        />
      )}
    </div>
  );
}
