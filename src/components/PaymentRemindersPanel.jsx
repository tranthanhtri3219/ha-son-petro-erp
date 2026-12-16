import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import CurrencyInput from './CurrencyInput';
import { Badge, Button, DataTableShell, EmptyState } from './ui/IndustrialUI';
import { getTodayVN, formatDateVN } from '../utils/vnDate';
import {
  PAYMENT_CATEGORIES,
  PAYMENT_CATEGORY_MAP,
  FREQUENCY_OPTIONS,
  FREQUENCY_LABEL_MAP,
  computeUpcomingPaymentObligations,
  fetchRecurringPaymentBundle,
  upsertRecurringScheduleRemote,
  deleteRecurringScheduleRemote,
  markRecurringSchedulePaidRemote,
  seedDefaultPetroleumSchedulesRemote,
} from '../services/paymentReminderService';

const formatVND = (num) => {
  const n = Math.round(Number(num || 0));
  if (n === 0) return '—';
  return `${n.toLocaleString('vi-VN')} ₫`;
};

const SOURCE_FILTERS = [
  { id: 'ALL', label: 'Tất cả nguồn' },
  { id: 'RECURRING', label: 'Chi định kỳ' },
  { id: 'APPROVED_REQUEST', label: 'ĐNTT chờ chi' },
  { id: 'SUPPLIER_INVOICE', label: 'HĐ NCC (331)' },
  { id: 'BANK_LOAN', label: 'Vay NH (341)' },
  { id: 'COMPLIANCE', label: 'Pháp lý / Kiểm định' },
];

const EMPTY_FORM = {
  id: null,
  title: '',
  category: 'OPERATING',
  frequency: 'MONTHLY',
  due_day: 5,
  due_month: 1,
  one_time_due_date: '',
  next_due_date: '',
  remind_before_days: 5,
  expected_amount: 0,
  station_id: '',
  partner_id: '',
  partner_name: '',
  payment_method: 'BANK_TRANSFER',
  note: '',
  is_active: true,
};

const renderUrgencyBadge = (item) => {
  if (item.urgency === 'OVERDUE') {
    return (
      <Badge tone="flame" variant="soft">
        Quá hạn {Math.abs(item.daysLeft)} ngày
      </Badge>
    );
  }
  if (item.urgency === 'DUE_TODAY') {
    return (
      <Badge tone="flame" variant="soft">
        Đến hạn hôm nay
      </Badge>
    );
  }
  if (item.urgency === 'DUE_SOON') {
    return (
      <Badge tone="amber" variant="soft">
        Còn {item.daysLeft} ngày
      </Badge>
    );
  }
  return (
    <Badge tone="slate" variant="soft">
      Còn {item.daysLeft} ngày
    </Badge>
  );
};

export default function PaymentRemindersPanel({
  setActiveTab = null,
  onSwitchToRequests = null,
  onUrgentCountChange = null,
}) {
  const { userProfile } = useAuth();
  const {
    stations = [],
    partners = [],
    requests = [],
    purchaseInvoices = [],
    bankLoans = [],
    complianceDocs = [],
    createRequest,
  } = useData();

  const companyId = userProfile?.company_id || null;

  const [subTab, setSubTab] = useState('UPCOMING'); // 'UPCOMING' | 'SCHEDULES' | 'HISTORY'
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [schedules, setSchedules] = useState([]);
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState({ tone: '', text: '' });

  // Modals
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [savingForm, setSavingForm] = useState(false);

  const [payingItem, setPayingItem] = useState(null);
  const [payForm, setPayForm] = useState({
    paidDate: getTodayVN(),
    paidAmount: 0,
    voucherNo: '',
    note: '',
  });
  const [savingPay, setSavingPay] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [creatingDnttUid, setCreatingDnttUid] = useState('');

  const showBanner = useCallback((tone, text) => {
    setBanner({ tone, text });
    setTimeout(() => setBanner({ tone: '', text: '' }), 6500);
  }, []);

  const loadBundle = useCallback(async () => {
    if (!companyId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const res = await fetchRecurringPaymentBundle({ companyId });
    if (res.error) {
      showBanner('flame', `Không thể tải lịch chi định kỳ: ${res.error}`);
    } else {
      setSchedules(res.schedules || []);
      setLogs(res.logs || []);
    }
    setLoading(false);
  }, [companyId, showBanner]);

  useEffect(() => {
    loadBundle();
  }, [loadBundle]);

  const obligations = useMemo(() => {
    return computeUpcomingPaymentObligations({
      schedules,
      logs,
      requests,
      purchaseInvoices,
      bankLoans,
      complianceDocs,
      stations,
      todayStr: getTodayVN(),
      horizonDays: 30,
    });
  }, [schedules, logs, requests, purchaseInvoices, bankLoans, complianceDocs, stations]);

  useEffect(() => {
    if (typeof onUrgentCountChange === 'function') {
      onUrgentCountChange(obligations.urgentCount);
    }
  }, [obligations.urgentCount, onUrgentCountChange]);

  const filteredUpcoming = useMemo(() => {
    if (sourceFilter === 'ALL') return obligations.items;
    return obligations.items.filter((i) => i.source === sourceFilter);
  }, [obligations.items, sourceFilter]);

  const stationNameMap = useMemo(() => {
    const m = new Map();
    (Array.isArray(stations) ? stations : []).forEach((s) => {
      if (s?.id) m.set(String(s.id), s.station_code || s.station_name || '');
    });
    return m;
  }, [stations]);

  const scheduleTitleMap = useMemo(() => {
    const m = new Map();
    schedules.forEach((s) => m.set(String(s.id), s));
    return m;
  }, [schedules]);

  const activeScheduleCount = useMemo(
    () => schedules.filter((s) => s.is_active !== false).length,
    [schedules]
  );

  // Mở modal tạo / sửa
  const openCreateModal = () => {
    setForm({
      ...EMPTY_FORM,
      one_time_due_date: getTodayVN(),
    });
    setShowScheduleModal(true);
  };

  const openEditModal = (sc) => {
    setForm({
      id: sc.id,
      title: sc.title || '',
      category: sc.category || 'OPERATING',
      frequency: sc.frequency || 'MONTHLY',
      due_day: Number(sc.due_day || 5),
      due_month: Number(sc.due_month || 1),
      one_time_due_date: sc.one_time_due_date || sc.next_due_date || getTodayVN(),
      next_due_date: sc.next_due_date || '',
      remind_before_days: Number(sc.remind_before_days ?? 5),
      expected_amount: Number(sc.expected_amount || 0),
      station_id: sc.station_id || '',
      partner_id: sc.partner_id || '',
      partner_name: sc.partner_name || '',
      payment_method: sc.payment_method || 'BANK_TRANSFER',
      note: sc.note || '',
      is_active: sc.is_active !== false,
    });
    setShowScheduleModal(true);
  };

  const handleSaveSchedule = async (e) => {
    e.preventDefault();
    if (!form.title.trim()) {
      showBanner('flame', 'Vui lòng nhập tên khoản chi.');
      return;
    }
    setSavingForm(true);
    const res = await upsertRecurringScheduleRemote({
      id: form.id,
      companyId,
      stationId: form.station_id || null,
      partnerId: form.partner_id || null,
      partnerName: form.partner_name || '',
      title: form.title,
      category: form.category,
      expectedAmount: Number(form.expected_amount || 0),
      frequency: form.frequency,
      dueDay: Number(form.due_day || 5),
      dueMonth: form.frequency === 'YEARLY' ? Number(form.due_month || 1) : null,
      oneTimeDueDate: form.frequency === 'ONE_TIME' ? form.one_time_due_date : null,
      remindBeforeDays: Number(form.remind_before_days ?? 5),
      paymentMethod: form.payment_method,
      nextDueDate: form.id ? form.next_due_date || null : null,
      note: form.note,
      isActive: form.is_active,
      createdBy: userProfile?.id || null,
    });
    setSavingForm(false);

    if (res.error) {
      showBanner('flame', `Lỗi lưu lịch chi: ${res.error}`);
      return;
    }
    setShowScheduleModal(false);
    showBanner('ok', form.id ? 'Đã cập nhật lịch chi định kỳ.' : 'Đã thêm lịch chi định kỳ mới.');
    await loadBundle();
  };

  const handleToggleActive = async (sc) => {
    const res = await upsertRecurringScheduleRemote({
      id: sc.id,
      companyId,
      stationId: sc.station_id,
      partnerId: sc.partner_id,
      partnerName: sc.partner_name,
      title: sc.title,
      category: sc.category,
      expectedAmount: sc.expected_amount,
      frequency: sc.frequency,
      dueDay: sc.due_day,
      dueMonth: sc.due_month,
      oneTimeDueDate: sc.one_time_due_date,
      remindBeforeDays: sc.remind_before_days,
      paymentMethod: sc.payment_method,
      nextDueDate: sc.next_due_date,
      note: sc.note,
      isActive: sc.is_active === false,
    });
    if (res.error) {
      showBanner('flame', `Không thể đổi trạng thái: ${res.error}`);
      return;
    }
    await loadBundle();
  };

  const handleDeleteSchedule = async (sc) => {
    if (!window.confirm(`Xóa lịch chi "${sc.title}"? Lịch sử các kỳ đã chi sẽ được xóa cùng.`)) return;
    const res = await deleteRecurringScheduleRemote(sc.id);
    if (!res.ok) {
      showBanner('flame', `Không thể xóa: ${res.error}`);
      return;
    }
    showBanner('ok', `Đã xóa lịch chi "${sc.title}".`);
    await loadBundle();
  };

  const handleSeedDefaults = async () => {
    setSeeding(true);
    const res = await seedDefaultPetroleumSchedulesRemote({
      companyId,
      userId: userProfile?.id || null,
      stations,
      existingSchedules: schedules,
    });
    setSeeding(false);
    if (res.error) {
      showBanner('flame', `Lỗi nạp bộ mẫu: ${res.error}`);
      return;
    }
    if (res.count === 0) {
      showBanner('ok', 'Bộ lịch mẫu tiêu chuẩn doanh nghiệp xăng dầu đã có đủ trong hệ thống.');
    } else {
      showBanner('ok', `Đã nạp thêm ${res.count} lịch chi định kỳ chuẩn DN xăng dầu.`);
      await loadBundle();
    }
  };

  // Mở modal xác nhận đã chi kỳ này
  const openPayModal = (item) => {
    setPayingItem(item);
    setPayForm({
      paidDate: getTodayVN(),
      paidAmount: Number(item.amount || 0),
      voucherNo: '',
      note: '',
    });
  };

  const handleConfirmPaid = async (e) => {
    e.preventDefault();
    if (!payingItem?.raw) return;
    setSavingPay(true);
    const res = await markRecurringSchedulePaidRemote({
      companyId,
      schedule: payingItem.raw,
      paidDate: payForm.paidDate,
      paidAmount: Number(payForm.paidAmount || 0),
      voucherNo: payForm.voucherNo,
      note: payForm.note,
      userProfile,
    });
    setSavingPay(false);

    if (res.error) {
      showBanner('flame', `Không thể xác nhận đã chi: ${res.error}`);
      return;
    }
    const nextDue = res.data?.nextDueDate;
    setPayingItem(null);
    showBanner(
      'ok',
      payingItem.raw.frequency === 'ONE_TIME'
        ? `Đã xác nhận thanh toán "${payingItem.title}" và tự động tắt nhắc hạn.`
        : `Đã xác nhận thanh toán kỳ ${res.data?.periodKey}. Lịch nhắc đã tự chuyển sang kỳ tiếp theo (${formatDateVN(nextDue)}).`
    );
    await loadBundle();
  };

  // Tạo nhanh Đề nghị thanh toán từ lịch chi định kỳ
  const handleCreateDnttFromSchedule = async (item) => {
    if (typeof createRequest !== 'function' || !item?.raw) return;
    setCreatingDnttUid(item.uid);
    try {
      const sc = item.raw;
      await createRequest(
        {
          request_type: 'PAYMENT',
          prefix: '#DNTT',
          station_id: sc.station_id || userProfile?.station_id || '',
          title: `${sc.title} (Kỳ ${item.periodKey})`,
          amount: Number(sc.expected_amount || 0),
          beneficiary_info: sc.partner_name || '',
          reason: `Thanh toán theo lịch chi định kỳ ${PAYMENT_CATEGORY_MAP[sc.category] || ''} — Hạn thanh toán: ${formatDateVN(item.dueDate)}.${sc.note ? ` ${sc.note}` : ''}`,
          is_tax_valid: true,
        },
        null
      );
      showBanner(
        'ok',
        `Đã lập Đề nghị thanh toán cho "${sc.title}" (Kỳ ${item.periodKey}). Bạn có thể chuyển sang tab Đề nghị chi để duyệt và in.`
      );
    } catch (err) {
      showBanner('flame', err?.message || 'Không thể lập Đề nghị thanh toán.');
    } finally {
      setCreatingDnttUid('');
    }
  };

  return (
    <div className="space-y-4">
      {banner.text && (
        <div
          className={`px-4 py-2.5 rounded-[var(--radius-md)] border text-xs font-medium flex items-center justify-between gap-2 ${
            banner.tone === 'flame'
              ? 'bg-[var(--flame-soft)] border-[var(--flame)]/30 text-[var(--flame)]'
              : 'bg-[var(--ok-soft)] border-[var(--ok)]/30 text-[var(--ok)]'
          }`}
        >
          <div className="flex items-center gap-2">
            <i
              className={`ph ${banner.tone === 'flame' ? 'ph-warning-circle' : 'ph-check-circle'} text-base shrink-0`}
            ></i>
            <span>{banner.text}</span>
          </div>
          <button type="button" onClick={() => setBanner({ tone: '', text: '' })} className="cursor-pointer">
            <i className="ph ph-x text-sm"></i>
          </button>
        </div>
      )}

      {/* 4 Ô KPI TỔNG HỢP */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1">
          <span className="text-[11px] font-semibold text-[var(--mute)]">Quá hạn cần xử lý</span>
          <div
            className={`text-xl font-bold tabular-nums ${
              obligations.overdueCount > 0 ? 'text-[var(--flame)]' : 'text-[var(--ink)]'
            }`}
          >
            {obligations.overdueCount} khoản
          </div>
          <span className="text-[11px] text-[var(--mute)]">Ưu tiên thanh toán ngay</span>
        </div>

        <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1">
          <span className="text-[11px] font-semibold text-[var(--mute)]">Sắp đến hạn</span>
          <div
            className={`text-xl font-bold tabular-nums ${
              obligations.dueSoonCount > 0 ? 'text-amber-700' : 'text-[var(--ink)]'
            }`}
          >
            {obligations.dueSoonCount} khoản
          </div>
          <span className="text-[11px] text-[var(--mute)]">Trong ngưỡng nhắc trước</span>
        </div>

        <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1">
          <span className="text-[11px] font-semibold text-[var(--mute)]">Tổng dự chi (30 ngày)</span>
          <div className="text-xl font-bold tabular-nums text-[var(--ink)] truncate">
            {obligations.totalUpcomingAmount > 0 ? formatVND(obligations.totalUpcomingAmount) : '0 ₫'}
          </div>
          <span className="text-[11px] text-[var(--mute)]">
            Gồm {obligations.items.length} nghĩa vụ từ 5 nguồn
          </span>
        </div>

        <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1">
          <span className="text-[11px] font-semibold text-[var(--mute)]">Lịch định kỳ đang bật</span>
          <div className="text-xl font-bold tabular-nums text-[var(--ink)]">
            {activeScheduleCount} / {schedules.length}
          </div>
          <span className="text-[11px] text-[var(--mute)]">Lưu đồng bộ Supabase</span>
        </div>
      </div>

      {/* THANH CÔNG CỤ & SUB-TABS */}
      <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-3 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'UPCOMING', label: 'Cần chi sắp tới', count: obligations.items.length },
            { id: 'SCHEDULES', label: 'Danh mục lịch định kỳ', count: schedules.length },
            { id: 'HISTORY', label: 'Lịch sử đã chi', count: logs.length },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 cursor-pointer ${
                subTab === tab.id
                  ? 'bg-[var(--teal)] text-white'
                  : 'bg-[var(--surface-muted)] text-[var(--ink-2)] hover:bg-slate-200/70'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] tabular-nums ${
                  subTab === tab.id ? 'bg-white/20 text-white' : 'bg-white text-[var(--mute)]'
                }`}
              >
                {tab.count}
              </span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleSeedDefaults}
            disabled={seeding}
          >
            <i className="ph ph-sparkle text-sm"></i>
            <span>{seeding ? 'Đang nạp...' : 'Nạp bộ mẫu DN xăng dầu'}</span>
          </Button>
          <Button type="button" variant="primary" size="sm" onClick={openCreateModal}>
            <i className="ph ph-plus text-sm"></i>
            <span>Thêm lịch chi</span>
          </Button>
        </div>
      </div>

      {/* =====================================================================
          TAB 1: CẦN CHI SẮP TỚI (TỔNG HỢP 5 NGUỒN TỰ ĐỘNG)
          ===================================================================== */}
      {subTab === 'UPCOMING' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {SOURCE_FILTERS.map((sf) => {
              const cnt =
                sf.id === 'ALL'
                  ? obligations.items.length
                  : obligations.items.filter((i) => i.source === sf.id).length;
              return (
                <button
                  key={sf.id}
                  type="button"
                  onClick={() => setSourceFilter(sf.id)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer ${
                    sourceFilter === sf.id
                      ? 'bg-[var(--ink)] text-white border-[var(--ink)]'
                      : 'bg-[var(--surface)] text-[var(--mute)] border-[var(--line)] hover:border-[var(--line-strong)]'
                  }`}
                >
                  {sf.label} ({cnt})
                </button>
              );
            })}
          </div>

          {loading ? (
            <div className="p-8 text-center bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] text-xs text-[var(--mute)]">
              Đang đồng bộ lịch nhắc chi từ Supabase...
            </div>
          ) : filteredUpcoming.length === 0 ? (
            <EmptyState
              message={
                schedules.length === 0
                  ? 'Chưa có lịch chi định kỳ hoặc nghĩa vụ thanh toán nào trong 30 ngày tới. Bấm "Nạp bộ mẫu DN xăng dầu" hoặc "Thêm lịch chi" để bắt đầu.'
                  : 'Không có khoản chi nào sắp đến hạn trong 30 ngày tới.'
              }
            />
          ) : (
            <DataTableShell>
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Hạn thanh toán</th>
                    <th>Mức độ</th>
                    <th>Nguồn</th>
                    <th>Nội dung khoản chi</th>
                    <th>Trạm / Đối tượng</th>
                    <th className="num">Số tiền dự kiến</th>
                    <th className="text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredUpcoming.map((item) => (
                    <tr key={item.uid}>
                      <td className="erp-mono text-xs font-medium whitespace-nowrap">
                        {formatDateVN(item.dueDate)}
                      </td>
                      <td className="whitespace-nowrap">{renderUrgencyBadge(item)}</td>
                      <td className="whitespace-nowrap">
                        <Badge tone={item.source === 'RECURRING' ? 'teal' : 'slate'} variant="soft">
                          {item.sourceLabel}
                        </Badge>
                      </td>
                      <td>
                        <div className="text-[13px] font-semibold text-[var(--ink)]">{item.title}</div>
                        <div className="text-[11px] text-[var(--mute)]">
                          {item.categoryLabel}
                          {item.periodKey ? ` · Kỳ ${item.periodKey}` : ''}
                        </div>
                      </td>
                      <td className="text-xs text-[var(--ink-2)]">
                        <div className="font-medium">{item.stationCode}</div>
                        {item.partnerName && item.partnerName !== '—' && (
                          <div className="text-[11px] text-[var(--mute)] truncate max-w-[180px]">
                            {item.partnerName}
                          </div>
                        )}
                      </td>
                      <td className="num font-semibold whitespace-nowrap">
                        {item.amount > 0 ? formatVND(item.amount) : 'Chưa ấn định'}
                      </td>
                      <td className="text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {item.source === 'RECURRING' ? (
                            <>
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                disabled={creatingDnttUid === item.uid}
                                onClick={() => handleCreateDnttFromSchedule(item)}
                                title="Tạo nhanh phiếu Đề nghị thanh toán từ lịch này"
                              >
                                {creatingDnttUid === item.uid ? 'Đang lập...' : 'Lập ĐNTT'}
                              </Button>
                              <Button
                                type="button"
                                variant="primary"
                                size="sm"
                                onClick={() => openPayModal(item)}
                                title="Xác nhận đã thanh toán kỳ này để tắt cảnh báo và chuyển sang kỳ sau"
                              >
                                Đã chi kỳ này
                              </Button>
                            </>
                          ) : item.source === 'APPROVED_REQUEST' ? (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => onSwitchToRequests?.()}
                            >
                              Mở ĐNTT
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => setActiveTab?.(item.targetTab)}
                            >
                              Mở phân hệ
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableShell>
          )}
        </div>
      )}

      {/* =====================================================================
          TAB 2: QUẢN LÝ DANH MỤC LỊCH CHI ĐỊNH KỲ
          ===================================================================== */}
      {subTab === 'SCHEDULES' && (
        <div>
          {schedules.length === 0 ? (
            <EmptyState message='Chưa có lịch chi định kỳ nào. Bấm "Nạp bộ mẫu DN xăng dầu" để tạo sẵn 7-8 lịch chuẩn (Lương, BHXH, Thuế, Điện nước từng trạm, Thuê mặt bằng, Phần mềm HĐĐT).' />
          ) : (
            <DataTableShell>
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Tên khoản chi</th>
                    <th>Nhóm & Chu kỳ</th>
                    <th>Trạm / Đối tác</th>
                    <th>Kỳ kế tiếp</th>
                    <th className="num">Dự chi</th>
                    <th>Trạng thái</th>
                    <th className="text-right">Quản lý</th>
                  </tr>
                </thead>
                <tbody>
                  {schedules.map((sc) => (
                    <tr key={sc.id} className={sc.is_active === false ? 'opacity-60' : ''}>
                      <td>
                        <div className="text-[13px] font-semibold text-[var(--ink)]">{sc.title}</div>
                        {sc.note && (
                          <div className="text-[11px] text-[var(--mute)] truncate max-w-[280px]">{sc.note}</div>
                        )}
                      </td>
                      <td className="text-xs whitespace-nowrap">
                        <div className="font-medium text-[var(--ink)]">
                          {PAYMENT_CATEGORY_MAP[sc.category] || sc.category}
                        </div>
                        <div className="text-[11px] text-[var(--mute)]">
                          {FREQUENCY_LABEL_MAP[sc.frequency] || sc.frequency}
                          {sc.frequency !== 'ONE_TIME' ? ` · Ngày ${sc.due_day}` : ''}
                          {sc.frequency === 'YEARLY' && sc.due_month ? `/${sc.due_month}` : ''} · Nhắc trước{' '}
                          {sc.remind_before_days} ngày
                        </div>
                      </td>
                      <td className="text-xs">
                        <div className="font-medium">
                          {sc.station_id ? stationNameMap.get(String(sc.station_id)) || 'Trạm' : 'VP / Toàn Cty'}
                        </div>
                        {sc.partner_name && (
                          <div className="text-[11px] text-[var(--mute)]">{sc.partner_name}</div>
                        )}
                      </td>
                      <td className="erp-mono text-xs whitespace-nowrap">
                        <div>{formatDateVN(sc.next_due_date)}</div>
                        {sc.last_paid_period && (
                          <div className="text-[10px] text-[var(--ok)]">Đã chi: {sc.last_paid_period}</div>
                        )}
                      </td>
                      <td className="num font-semibold whitespace-nowrap">
                        {Number(sc.expected_amount || 0) > 0 ? formatVND(sc.expected_amount) : 'Chưa cố định'}
                      </td>
                      <td className="whitespace-nowrap">
                        <Badge tone={sc.is_active !== false ? 'ok' : 'slate'} variant="soft">
                          {sc.is_active !== false ? 'Đang nhắc' : 'Tạm dừng'}
                        </Badge>
                      </td>
                      <td className="text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <Button type="button" variant="secondary" size="sm" onClick={() => openEditModal(sc)}>
                            Sửa
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => handleToggleActive(sc)}
                          >
                            {sc.is_active !== false ? 'Tắt' : 'Bật'}
                          </Button>
                          <button
                            type="button"
                            onClick={() => handleDeleteSchedule(sc)}
                            className="p-1.5 text-slate-400 hover:text-[var(--flame)] rounded-md cursor-pointer"
                            title="Xóa lịch chi"
                          >
                            <i className="ph ph-trash text-sm"></i>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableShell>
          )}
        </div>
      )}

      {/* =====================================================================
          TAB 3: LỊCH SỬ ĐÃ CHI
          ===================================================================== */}
      {subTab === 'HISTORY' && (
        <div>
          {logs.length === 0 ? (
            <EmptyState message="Chưa có lịch sử xác nhận thanh toán kỳ định kỳ nào." />
          ) : (
            <DataTableShell>
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Ngày chi</th>
                    <th>Kỳ</th>
                    <th>Khoản chi</th>
                    <th>Số chứng từ</th>
                    <th className="num">Số tiền thực chi</th>
                    <th>Người xác nhận</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((lg) => {
                    const sc = scheduleTitleMap.get(String(lg.schedule_id));
                    return (
                      <tr key={lg.id}>
                        <td className="erp-mono text-xs whitespace-nowrap">{formatDateVN(lg.paid_date)}</td>
                        <td className="erp-mono text-xs whitespace-nowrap">{lg.period_key}</td>
                        <td>
                          <div className="text-[13px] font-semibold text-[var(--ink)]">
                            {sc?.title || 'Khoản chi định kỳ'}
                          </div>
                          {lg.note && <div className="text-[11px] text-[var(--mute)]">{lg.note}</div>}
                        </td>
                        <td className="erp-mono text-xs text-[var(--teal)] whitespace-nowrap">
                          {lg.voucher_no || '—'}
                        </td>
                        <td className="num font-semibold whitespace-nowrap">{formatVND(lg.paid_amount)}</td>
                        <td className="text-xs text-[var(--mute)] whitespace-nowrap">
                          {lg.confirmed_by_name || 'Kế toán'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </DataTableShell>
          )}
        </div>
      )}

      {/* =====================================================================
          MODAL THÊM / SỬA LỊCH CHI ĐỊNH KỲ
          ===================================================================== */}
      {showScheduleModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-[var(--line)] shadow-xl w-full max-w-xl max-h-[90vh] overflow-y-auto">
            <div className="px-5 py-4 border-b border-[var(--line)] flex items-center justify-between">
              <h3 className="text-sm font-bold text-[var(--ink)]">
                {form.id ? 'Cập nhật lịch chi định kỳ' : 'Thêm lịch chi & nhắc hạn mới'}
              </h3>
              <button
                type="button"
                onClick={() => setShowScheduleModal(false)}
                className="text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            <form onSubmit={handleSaveSchedule} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">
                  Tên khoản chi <span className="text-[var(--flame)]">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={form.title}
                  onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                  placeholder="VD: Tiền thuê mặt bằng CH22, Nộp BHXH hàng tháng..."
                  className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg focus:outline-none focus:border-[var(--teal)]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">Nhóm chi phí</label>
                  <select
                    value={form.category}
                    onChange={(e) => setForm((p) => ({ ...p, category: e.target.value }))}
                    className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg bg-white"
                  >
                    {PAYMENT_CATEGORIES.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">Chu kỳ lặp</label>
                  <select
                    value={form.frequency}
                    onChange={(e) => setForm((p) => ({ ...p, frequency: e.target.value }))}
                    className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg bg-white"
                  >
                    {FREQUENCY_OPTIONS.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {form.frequency === 'ONE_TIME' ? (
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">Ngày đến hạn *</label>
                    <input
                      type="date"
                      required
                      value={form.one_time_due_date}
                      onChange={(e) =>
                        setForm((p) => ({
                          ...p,
                          one_time_due_date: e.target.value,
                          next_due_date: e.target.value,
                        }))
                      }
                      className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg"
                    />
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">
                        Ngày đến hạn (1–31)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={31}
                        value={form.due_day}
                        onChange={(e) => setForm((p) => ({ ...p, due_day: Number(e.target.value || 1) }))}
                        className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg"
                      />
                    </div>
                    {form.frequency === 'YEARLY' ? (
                      <div>
                        <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">Tháng (1–12)</label>
                        <input
                          type="number"
                          min={1}
                          max={12}
                          value={form.due_month}
                          onChange={(e) => setForm((p) => ({ ...p, due_month: Number(e.target.value || 1) }))}
                          className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg"
                        />
                      </div>
                    ) : form.id ? (
                      <div>
                        <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">Hạn kỳ tới</label>
                        <input
                          type="date"
                          value={form.next_due_date}
                          onChange={(e) => setForm((p) => ({ ...p, next_due_date: e.target.value }))}
                          className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg"
                        />
                      </div>
                    ) : (
                      <div />
                    )}
                  </>
                )}

                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">Nhắc trước (ngày)</label>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={form.remind_before_days}
                    onChange={(e) => setForm((p) => ({ ...p, remind_before_days: Number(e.target.value || 0) }))}
                    className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">
                    Số tiền dự kiến (₫)
                  </label>
                  <CurrencyInput
                    value={form.expected_amount}
                    onChange={(val) => setForm((p) => ({ ...p, expected_amount: Number(val || 0) }))}
                    placeholder="0 (nếu biến động theo kỳ)"
                    className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">Trạm áp dụng</label>
                  <select
                    value={form.station_id}
                    onChange={(e) => setForm((p) => ({ ...p, station_id: e.target.value }))}
                    className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg bg-white"
                  >
                    <option value="">VP / Toàn công ty</option>
                    {stations.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.station_code} — {st.station_name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">
                    Đơn vị thụ hưởng / NCC
                  </label>
                  <input
                    type="text"
                    list="hsp-payment-partners-list"
                    value={form.partner_name}
                    onChange={(e) => {
                      const val = e.target.value;
                      const found = partners.find(
                        (pt) => (pt.name || pt.partner_name || '').toLowerCase() === val.toLowerCase()
                      );
                      setForm((p) => ({
                        ...p,
                        partner_name: val,
                        partner_id: found?.id || '',
                      }));
                    }}
                    placeholder="Nhập tên hoặc chọn từ danh mục..."
                    className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg"
                  />
                  <datalist id="hsp-payment-partners-list">
                    {partners.slice(0, 100).map((pt) => (
                      <option key={pt.id} value={pt.name || pt.partner_name || ''} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">Hình thức chi</label>
                  <select
                    value={form.payment_method}
                    onChange={(e) => setForm((p) => ({ ...p, payment_method: e.target.value }))}
                    className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg bg-white"
                  >
                    <option value="BANK_TRANSFER">Chuyển khoản (UNC / 1121)</option>
                    <option value="CASH">Tiền mặt (Phiếu chi / 1111)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">Ghi chú / Hợp đồng</label>
                <textarea
                  rows={2}
                  value={form.note}
                  onChange={(e) => setForm((p) => ({ ...p, note: e.target.value }))}
                  placeholder="Số hợp đồng, số tài khoản thụ hưởng, lưu ý hạn kê khai..."
                  className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg"
                />
              </div>

              <div className="pt-2 border-t border-[var(--line)] flex items-center justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setShowScheduleModal(false)}>
                  Hủy
                </Button>
                <Button type="submit" variant="primary" disabled={savingForm}>
                  {savingForm ? 'Đang lưu...' : form.id ? 'Lưu thay đổi' : 'Lưu lịch chi'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =====================================================================
          MODAL XÁC NHẬN ĐÃ CHI KỲ NÀY (TẮT CẢNH BÁO & CUỘN KỲ TIẾP THEO)
          ===================================================================== */}
      {payingItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-[var(--line)] shadow-xl w-full max-w-md">
            <div className="px-5 py-4 border-b border-[var(--line)] flex items-center justify-between">
              <h3 className="text-sm font-bold text-[var(--ink)]">Xác nhận đã chi kỳ này</h3>
              <button
                type="button"
                onClick={() => setPayingItem(null)}
                className="text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            <form onSubmit={handleConfirmPaid} className="p-5 space-y-3.5">
              <div className="p-3 rounded-lg bg-[var(--surface-muted)] border border-[var(--line)] text-xs space-y-1">
                <div className="font-bold text-[var(--ink)]">{payingItem.title}</div>
                <div className="text-[var(--mute)]">
                  Kỳ thanh toán: <strong className="text-[var(--ink)]">{payingItem.periodKey}</strong> · Hạn:{' '}
                  <strong className="text-[var(--ink)]">{formatDateVN(payingItem.dueDate)}</strong>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">Ngày thực chi *</label>
                  <input
                    type="date"
                    required
                    value={payForm.paidDate}
                    onChange={(e) => setPayForm((p) => ({ ...p, paidDate: e.target.value }))}
                    className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">Số chứng từ / UNC</label>
                  <input
                    type="text"
                    value={payForm.voucherNo}
                    onChange={(e) => setPayForm((p) => ({ ...p, voucherNo: e.target.value }))}
                    placeholder="VD: UNC-2612-001"
                    className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">Số tiền thực chi (₫)</label>
                <CurrencyInput
                  value={payForm.paidAmount}
                  onChange={(val) => setPayForm((p) => ({ ...p, paidAmount: Number(val || 0) }))}
                  className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[var(--ink-2)] mb-1">Ghi chú</label>
                <input
                  type="text"
                  value={payForm.note}
                  onChange={(e) => setPayForm((p) => ({ ...p, note: e.target.value }))}
                  placeholder="Đã chuyển khoản Shinhan / ACB..."
                  className="w-full px-3 py-2 text-xs border border-[var(--line)] rounded-lg"
                />
              </div>

              <p className="text-[11px] text-[var(--mute)] leading-relaxed">
                Sau khi xác nhận, cảnh báo kỳ này sẽ tự động biến mất và hệ thống tự chuyển ngày nhắc sang kỳ kế tiếp.
              </p>

              <div className="pt-2 border-t border-[var(--line)] flex items-center justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setPayingItem(null)}>
                  Hủy
                </Button>
                <Button type="submit" variant="primary" disabled={savingPay}>
                  {savingPay ? 'Đang ghi nhận...' : 'Xác nhận đã chi'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
