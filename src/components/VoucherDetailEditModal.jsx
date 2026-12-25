import React, { useEffect, useMemo, useState } from 'react';
import { useData } from '../contexts/DataContext';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { isSupabaseMode } from '../utils/dataMode';
import {
  getVoucherDetailRpc,
  unpostVoucherRpc,
  updateDraftVoucherRpc,
  repostDraftVoucherRpc,
  deleteDraftVoucherRpc,
  unpostAndDeleteVoucherRpc,
  reverseVoucherRpc,
} from '../services/voucherService';

const formatVND = (val) => new Intl.NumberFormat('vi-VN').format(Math.round(Number(val || 0)));

const BASE_TT99_ACCOUNTS = [
  { code: '1111', label: '1111 — Tiền mặt VND' },
  { code: '1121', label: '1121 — Tiền gửi ngân hàng VND' },
  { code: '113', label: '113 — Tiền đang chuyển (Nội bộ)' },
  { code: '1281', label: '1281 — Tiền gửi có kỳ hạn' },
  { code: '131', label: '131 — Phải thu của khách hàng' },
  { code: '131-POS', label: '131-POS — Quẹt thẻ POS chờ về' },
  { code: '1331', label: '1331 — Thuế GTGT được khấu trừ (Hàng hóa/DV)' },
  { code: '1332', label: '1332 — Thuế GTGT được khấu trừ (TSCĐ)' },
  { code: '1381', label: '1381 — Tài sản thiếu chờ xử lý' },
  { code: '1388', label: '1388 — Phải thu khác / Cổ đông rút / BCC' },
  { code: '141', label: '141 — Tạm ứng nhân viên' },
  { code: '152', label: '152 — Nguyên liệu, vật liệu' },
  { code: '153', label: '153 — Công cụ, dụng cụ' },
  { code: '1561', label: '1561 — Giá mua hàng hóa (Xăng dầu)' },
  { code: '1562', label: '1562 — Chi phí thu mua hàng hóa (Cước VC)' },
  { code: '211', label: '211 — Tài sản cố định hữu hình' },
  { code: '214', label: '214 — Hao mòn TSCĐ' },
  { code: '241', label: '241 — Xây dựng cơ bản dở dang' },
  { code: '242', label: '242 — Chi phí trả trước' },
  { code: '331', label: '331 — Phải trả cho người bán' },
  { code: '3331', label: '3331 — Thuế GTGT phải nộp' },
  { code: '33311', label: '33311 — Thuế GTGT đầu ra' },
  { code: '3334', label: '3334 — Thuế TNDN phải nộp' },
  { code: '3335', label: '3335 — Thuế TNCN phải nộp' },
  { code: '3338', label: '3338 — Thuế BVMT & thuế khác' },
  { code: '3339', label: '3339 — Phí, lệ phí & nộp NSNN' },
  { code: '334', label: '334 — Phải trả người lao động' },
  { code: '3383', label: '3383 — Bảo hiểm xã hội (BHXH)' },
  { code: '3384', label: '3384 — Bảo hiểm y tế (BHYT)' },
  { code: '3386', label: '3386 — Bảo hiểm thất nghiệp (BHTN)' },
  { code: '3388', label: '3388 — Phải trả khác / Cổ đông nộp / BCC' },
  { code: '3411', label: '3411 — Các khoản đi vay ngân hàng' },
  { code: '4111', label: '4111 — Vốn góp của chủ sở hữu' },
  { code: '421', label: '421 — Lợi nhuận sau thuế chưa phân phối' },
  { code: '5111', label: '5111 — Doanh thu bán hàng hóa' },
  { code: '5113', label: '5113 — Doanh thu cung cấp dịch vụ' },
  { code: '515', label: '515 — Doanh thu hoạt động tài chính' },
  { code: '632', label: '632 — Giá vốn hàng bán' },
  { code: '635', label: '635 — Chi phí tài chính (Lãi vay)' },
  { code: '641', label: '641 — Chi phí bán hàng' },
  { code: '6411', label: '6411 — Chi phí nhân viên bán hàng' },
  { code: '6417', label: '6417 — Chi phí dịch vụ mua ngoài (BH)' },
  { code: '6418', label: '6418 — Chi phí bằng tiền khác (BH)' },
  { code: '642', label: '642 — Chi phí quản lý doanh nghiệp' },
  { code: '6421', label: '6421 — Chi phí nhân viên quản lý' },
  { code: '6422', label: '6422 — Chi phí vật liệu quản lý' },
  { code: '6423', label: '6423 — Chi phí đồ dùng văn phòng' },
  { code: '6424', label: '6424 — Chi phí khấu hao TSCĐ' },
  { code: '6425', label: '6425 — Thuế, phí và lệ phí' },
  { code: '6427', label: '6427 — Chi phí dịch vụ mua ngoài (QLDN)' },
  { code: '6428', label: '6428 — Chi phí bằng tiền khác (QLDN)' },
  { code: '711', label: '711 — Thu nhập khác' },
  { code: '811', label: '811 — Chi phí khác' },
  { code: '8211', label: '8211 — Chi phí thuế TNDN hiện hành' },
  { code: '911', label: '911 — Xác định kết quả kinh doanh' },
];

const VOUCHER_TYPE_LABELS = {
  HDM: 'Chứng từ mua hàng',
  HDB: 'Chứng từ bán hàng',
  BC: 'Giấy báo Có (Thu NH)',
  BN: 'Ủy nhiệm chi (Chi NH)',
  UNC: 'Ủy nhiệm chi',
  PT: 'Phiếu thu tiền mặt',
  PC: 'Phiếu chi tiền mặt',
  PNK: 'Phiếu nhập kho',
  PXK: 'Phiếu xuất kho',
  NVK: 'Chứng từ nghiệp vụ khác',
  PKT: 'Phiếu kế toán',
  M16: 'Chốt ca bán hàng M16',
  BCC: 'Quyết toán BCC',
  KHC: 'Khấu hao / Phân bổ',
};

/**
 * Modal chuẩn MISA dùng chung toàn hệ thống:
 * Xem chứng từ -> Bỏ ghi (POSTED -> DRAFT) -> Sửa trực tiếp -> Ghi sổ lại / Xóa chứng từ.
 * Hỗ trợ truyền `voucherId` (UUID) hoặc `voucherNo` (tự động tra UUID).
 */
export default function VoucherDetailEditModal({
  voucherId = null,
  voucherNo = null,
  onClose,
  onChanged,
}) {
  const { partners = [], stations = [], systemConfig, refreshAccountingPeriod } = useData();

  const [resolvedId, setResolvedId] = useState(voucherId || null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const [detail, setDetail] = useState(null);
  const [formHeader, setFormHeader] = useState({
    voucher_date: '',
    description: '',
    partner_id: '',
    station_id: '',
  });
  const [formLines, setFormLines] = useState([]);

  const accountOptions = useMemo(() => {
    const bankAccounts = systemConfig?.bankingAndCredit?.bankAccounts || [];
    const bankOpts = (Array.isArray(bankAccounts) ? bankAccounts : []).map((b) => ({
      code: b.sub_account || `1121-${b.bank_code || 'MB'}`,
      label: `${b.sub_account || '1121'} — ${b.bank_name || 'Ngân hàng'}`,
    }));
    const safeOpts = [
      { code: '1111-VP', label: '1111-VP — Quỹ tiền mặt Văn phòng' },
      ...(Array.isArray(stations) ? stations : []).map((s) => {
        const suffix = String(s.station_code || s.code || '').replace(/^HSP-/i, '');
        return { code: `1111-${suffix}`, label: `1111-${suffix} — Két ${s.station_name || suffix}` };
      }),
    ];
    const seen = new Set();
    return [...bankOpts, ...safeOpts, ...BASE_TT99_ACCOUNTS].filter((item) => {
      if (!item.code || seen.has(item.code)) return false;
      seen.add(item.code);
      return true;
    });
  }, [systemConfig, stations]);

  const sortedPartners = useMemo(() => {
    return [...(Array.isArray(partners) ? partners : [])]
      .filter((p) => p && p.id)
      .sort((a, b) =>
        String(a.partner_name || a.name || '').localeCompare(String(b.partner_name || b.name || ''), 'vi')
      );
  }, [partners]);

  const loadVoucher = async (targetId) => {
    if (!targetId) return;
    setLoading(true);
    setErrorMsg('');
    const res = await getVoucherDetailRpc(targetId);
    if (res.error || !res.data?.voucher) {
      setErrorMsg(res.error || 'Không tải được chi tiết chứng từ.');
      setLoading(false);
      return;
    }
    const v = res.data.voucher;
    const ls = Array.isArray(res.data.lines) ? res.data.lines : [];
    setDetail(res.data);
    setFormHeader({
      voucher_date: v.voucher_date || '',
      description: v.description || '',
      partner_id: v.partner_id || '',
      station_id: v.station_id || '',
    });
    setFormLines(
      ls.map((ln, idx) => ({
        _key: ln.id || `line-${idx}`,
        description: ln.description || v.description || '',
        debit_account: ln.debit_account || '',
        credit_account: ln.credit_account || '',
        amount: Number(ln.amount || 0),
        partner_id: ln.partner_id || v.partner_id || '',
        station_id: ln.station_id || v.station_id || '',
        vat_group: Number(ln.vat_group || 1),
        is_cit_deductible: ln.is_cit_deductible !== false,
      }))
    );
    setLoading(false);
  };

  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      if (voucherId) {
        setResolvedId(voucherId);
        await loadVoucher(voucherId);
        return;
      }
      if (voucherNo && isSupabaseMode() && isSupabaseConfigured && supabase) {
        setLoading(true);
        setErrorMsg('');
        const { data, error } = await supabase
          .from('vouchers')
          .select('id')
          .eq('voucher_no', voucherNo)
          .limit(1)
          .maybeSingle();
        if (cancelled) return;
        if (error || !data?.id) {
          setErrorMsg(error?.message || `Không tìm thấy chứng từ số ${voucherNo}.`);
          setLoading(false);
          return;
        }
        setResolvedId(data.id);
        await loadVoucher(data.id);
      } else {
        setLoading(false);
        setErrorMsg('Thiếu mã chứng từ để xem chi tiết.');
      }
    };
    init();
    return () => {
      cancelled = true;
    };
  }, [voucherId, voucherNo]);

  const voucher = detail?.voucher || null;
  const isDraft = voucher?.status === 'DRAFT';
  const isPosted = voucher?.status === 'POSTED';
  const isPeriodLocked = Boolean(detail?.is_period_locked);
  const totalAmount = useMemo(
    () => formLines.reduce((sum, ln) => sum + Number(ln.amount || 0), 0),
    [formLines]
  );

  const triggerRefresh = async () => {
    try {
      await refreshAccountingPeriod?.({ silent: true });
    } catch {
      // ignore
    }
    if (typeof onChanged === 'function') {
      await onChanged();
    }
  };

  const handleUnpost = async () => {
    if (!resolvedId) return;
    setBusyAction('unpost');
    setErrorMsg('');
    setSuccessMsg('');
    const res = await unpostVoucherRpc(resolvedId, `Bỏ ghi chứng từ ${voucher?.voucher_no || ''} để chỉnh sửa`);
    setBusyAction('');
    if (res.error) {
      setErrorMsg(res.error);
      return;
    }
    setSuccessMsg('Đã Bỏ ghi (Chưa ghi sổ). Bạn có thể sửa trực tiếp TK Nợ/Có, Trạm, Đối tượng, Số tiền rồi bấm "Lưu & Ghi sổ lại".');
    await loadVoucher(resolvedId);
    await triggerRefresh();
  };

  const buildUpdatePayload = () => ({
    voucher_date: formHeader.voucher_date,
    description: formHeader.description,
    partner_id: formHeader.partner_id || null,
    clear_partner: !formHeader.partner_id,
    station_id: formHeader.station_id || null,
    clear_station: !formHeader.station_id,
    lines: formLines.map((ln) => ({
      description: ln.description || formHeader.description,
      debit_account: String(ln.debit_account || '').trim(),
      credit_account: String(ln.credit_account || '').trim(),
      amount: Number(ln.amount || 0),
      partner_id: formHeader.partner_id || null,
      station_id: formHeader.station_id || null,
      vat_group: Number(ln.vat_group || 1),
      is_cit_deductible: ln.is_cit_deductible !== false,
    })),
  });

  const validateLines = () => {
    if (formLines.length === 0) return 'Chứng từ phải có ít nhất 1 dòng định khoản.';
    for (let i = 0; i < formLines.length; i += 1) {
      const ln = formLines[i];
      if (!String(ln.debit_account || '').trim() || !String(ln.credit_account || '').trim()) {
        return `Dòng ${i + 1}: Chưa chọn đủ TK Nợ và TK Có.`;
      }
      if (String(ln.debit_account).trim() === String(ln.credit_account).trim()) {
        return `Dòng ${i + 1}: TK Nợ và TK Có không được trùng nhau (${ln.debit_account}).`;
      }
      if (Number(ln.amount || 0) <= 0) {
        return `Dòng ${i + 1}: Số tiền phải lớn hơn 0.`;
      }
    }
    return null;
  };

  const handleSaveDraftOnly = async () => {
    const err = validateLines();
    if (err) {
      setErrorMsg(err);
      return;
    }
    setBusyAction('save_draft');
    setErrorMsg('');
    setSuccessMsg('');
    const res = await updateDraftVoucherRpc(resolvedId, buildUpdatePayload());
    setBusyAction('');
    if (res.error) {
      setErrorMsg(res.error);
      return;
    }
    setSuccessMsg('Đã lưu bản nháp (Chưa ghi sổ).');
    await loadVoucher(resolvedId);
    await triggerRefresh();
  };

  const handleSaveAndRepost = async () => {
    const err = validateLines();
    if (err) {
      setErrorMsg(err);
      return;
    }
    setBusyAction('save_repost');
    setErrorMsg('');
    setSuccessMsg('');
    const updRes = await updateDraftVoucherRpc(resolvedId, buildUpdatePayload());
    if (updRes.error) {
      setBusyAction('');
      setErrorMsg(updRes.error);
      return;
    }
    const postRes = await repostDraftVoucherRpc(resolvedId);
    setBusyAction('');
    if (postRes.error) {
      setErrorMsg(postRes.error);
      return;
    }
    setSuccessMsg(`Đã lưu sửa đổi & Ghi sổ lại chứng từ ${voucher?.voucher_no || ''} thành công!`);
    await loadVoucher(resolvedId);
    await triggerRefresh();
  };

  const handleDeleteDraft = async () => {
    const confirmed = window.confirm(
      `Xác nhận XÓA chứng từ ${voucher?.voucher_no || ''}?\n\nHệ thống sẽ xóa sạch bút toán này (không tạo dòng đảo) và tự trả hóa đơn GDT / chứng từ nguồn về trạng thái Chưa hạch toán (UNPOSTED).`
    );
    if (!confirmed) return;
    setBusyAction('delete');
    setErrorMsg('');
    const res = isPosted
      ? await unpostAndDeleteVoucherRpc(resolvedId, `Bỏ ghi & xóa chứng từ ${voucher?.voucher_no || ''}`)
      : await deleteDraftVoucherRpc(resolvedId, `Xóa chứng từ nháp ${voucher?.voucher_no || ''}`);
    setBusyAction('');
    if (res.error) {
      setErrorMsg(res.error);
      return;
    }
    await triggerRefresh();
    onClose?.();
  };

  const handleReverseLockedPeriod = async () => {
    const confirmed = window.confirm(
      `Chứng từ ${voucher?.voucher_no || ''} thuộc kỳ đã khóa sổ. Xác nhận lập bút toán đảo theo TT99?`
    );
    if (!confirmed) return;
    setBusyAction('reverse');
    setErrorMsg('');
    const res = await reverseVoucherRpc(resolvedId, `Ghi đảo chứng từ kỳ đã khóa ${voucher?.voucher_no || ''}`);
    setBusyAction('');
    if (res.error) {
      setErrorMsg(res.error);
      return;
    }
    setSuccessMsg(`Đã lập bút toán đảo ${res.data?.voucher_no || ''}.`);
    await loadVoucher(resolvedId);
    await triggerRefresh();
  };

  const updateLine = (idx, patch) => {
    setFormLines((prev) => prev.map((ln, i) => (i === idx ? { ...ln, ...patch } : ln)));
  };

  const addLine = () => {
    setFormLines((prev) => [
      ...prev,
      {
        _key: `new-${Date.now()}-${prev.length}`,
        description: formHeader.description || '',
        debit_account: prev[prev.length - 1]?.debit_account || '6427',
        credit_account: prev[prev.length - 1]?.credit_account || '331',
        amount: 0,
        partner_id: formHeader.partner_id || '',
        station_id: formHeader.station_id || '',
        vat_group: 1,
        is_cit_deductible: true,
      },
    ]);
  };

  const removeLine = (idx) => {
    setFormLines((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)));
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/45 backdrop-blur-[2px] p-3 md:p-5">
      <div className="bg-white w-full max-w-5xl max-h-[92vh] rounded-2xl shadow-2xl border border-slate-200/80 flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3 bg-[#F8FAFC]">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center border border-teal-100">
              <i className="ph ph-file-text text-lg" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-bold text-slate-900 font-mono">
                  {voucher?.voucher_no || voucherNo || 'Chi tiết chứng từ'}
                </h3>
                {voucher?.voucher_type && (
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-slate-100 text-slate-700">
                    {VOUCHER_TYPE_LABELS[voucher.voucher_type] || voucher.voucher_type}
                  </span>
                )}
                {isPosted && (
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    Đã ghi sổ (POSTED)
                  </span>
                )}
                {isDraft && (
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                    Chưa ghi sổ (Đang sửa)
                  </span>
                )}
                {isPeriodLocked && (
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                    Kỳ đã khóa sổ ({detail?.lock_date})
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Chuẩn thao tác MISA: bấm <b>Bỏ ghi</b> để mở khóa sửa TK Nợ/Có, Trạm, Đối tượng, Số tiền hoặc Xóa chứng từ mà không tạo dòng đảo.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center cursor-pointer"
          >
            <i className="ph ph-x text-lg" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {loading ? (
            <div className="py-16 text-center text-slate-400 text-sm">
              <i className="ph ph-spinner-gap animate-spin text-2xl text-teal-600 mb-2 block" />
              Đang tải chi tiết chứng từ từ Supabase...
            </div>
          ) : (
            <>
              {errorMsg && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2">
                  <i className="ph ph-warning-circle text-base shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}
              {successMsg && (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-start gap-2">
                  <i className="ph ph-check-circle text-base shrink-0 mt-0.5" />
                  <span>{successMsg}</span>
                </div>
              )}

              {/* Thông tin hóa đơn / chứng từ nguồn liên kết */}
              {Array.isArray(detail?.linked_gdt) && detail.linked_gdt.length > 0 && (
                <div className="p-3 rounded-xl bg-teal-50/60 border border-teal-200/70 text-xs text-teal-900 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <i className="ph ph-receipt text-base text-teal-700" />
                    <span>
                      <b>Liên kết HĐĐT GDT:</b>{' '}
                      {detail.linked_gdt.map((g) => `${g.serial || ''}/${g.invoice_no || ''} (${g.invoice_date || ''}) — ${g.counterparty_name || ''}`).join('; ')}
                    </span>
                  </div>
                  <span className="font-mono font-bold tabular-nums">
                    {formatVND(detail.linked_gdt.reduce((s, g) => s + Number(g.total_amount || 0), 0))} ₫
                  </span>
                </div>
              )}

              {/* Thông tin chung chứng từ */}
              {voucher && (
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 p-4 rounded-xl bg-slate-50/70 border border-slate-200/70">
                  <div className="md:col-span-3">
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">Ngày hạch toán</label>
                    <input
                      type="date"
                      disabled={!isDraft}
                      value={formHeader.voucher_date}
                      onChange={(e) => setFormHeader((p) => ({ ...p, voucher_date: e.target.value }))}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-mono bg-white disabled:bg-slate-100 disabled:text-slate-600 outline-none focus:border-teal-500"
                    />
                  </div>
                  <div className="md:col-span-4">
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">Đơn vị / Trạm xăng</label>
                    <select
                      disabled={!isDraft}
                      value={formHeader.station_id || ''}
                      onChange={(e) => setFormHeader((p) => ({ ...p, station_id: e.target.value }))}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-white disabled:bg-slate-100 disabled:text-slate-600 outline-none focus:border-teal-500"
                    >
                      <option value="">Văn phòng Công ty (VP)</option>
                      {(Array.isArray(stations) ? stations : []).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.station_code || s.code} — {s.station_name || s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="md:col-span-5">
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">Đối tượng (KH / NCC / Cổ đông)</label>
                    <select
                      disabled={!isDraft}
                      value={formHeader.partner_id || ''}
                      onChange={(e) => setFormHeader((p) => ({ ...p, partner_id: e.target.value }))}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-white disabled:bg-slate-100 disabled:text-slate-600 outline-none focus:border-teal-500"
                    >
                      <option value="">-- Không gắn đối tượng --</option>
                      {sortedPartners.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.partner_name || p.name} {p.tax_code ? `(${p.tax_code})` : p.partner_code ? `(${p.partner_code})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="md:col-span-12">
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">Diễn giải chứng từ</label>
                    <input
                      type="text"
                      disabled={!isDraft}
                      value={formHeader.description}
                      onChange={(e) => setFormHeader((p) => ({ ...p, description: e.target.value }))}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-white disabled:bg-slate-100 disabled:text-slate-600 outline-none focus:border-teal-500"
                    />
                  </div>
                </div>
              )}

              {/* Bảng dòng định khoản chi tiết */}
              {voucher && (
                <div className="border border-slate-200/80 rounded-xl overflow-hidden">
                  <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200/80 flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700">
                      Hạch toán chi tiết ({formLines.length} dòng)
                    </span>
                    {isDraft && (
                      <button
                        type="button"
                        onClick={addLine}
                        className="px-2.5 py-1 rounded-lg bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 text-[11px] font-semibold cursor-pointer"
                      >
                        + Thêm dòng hạch toán
                      </button>
                    )}
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left border-collapse">
                      <thead className="bg-white text-slate-500 border-b border-slate-100 text-[11px]">
                        <tr>
                          <th className="p-2.5 w-8 text-center">#</th>
                          <th className="p-2.5 min-w-[200px]">Diễn giải dòng</th>
                          <th className="p-2.5 w-44">TK Nợ</th>
                          <th className="p-2.5 w-44">TK Có</th>
                          <th className="p-2.5 w-36 text-right">Số tiền (VNĐ)</th>
                          {isDraft && <th className="p-2.5 w-10 text-center" />}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 bg-white">
                        {formLines.map((ln, idx) => (
                          <tr key={ln._key}>
                            <td className="p-2 text-center text-slate-400 font-mono">{idx + 1}</td>
                            <td className="p-2">
                              <input
                                type="text"
                                disabled={!isDraft}
                                value={ln.description}
                                onChange={(e) => updateLine(idx, { description: e.target.value })}
                                className="w-full px-2 py-1.5 rounded border border-slate-200 text-xs bg-white disabled:bg-slate-50 disabled:border-transparent outline-none focus:border-teal-500"
                              />
                            </td>
                            <td className="p-2">
                              <select
                                disabled={!isDraft}
                                value={ln.debit_account}
                                onChange={(e) => updateLine(idx, { debit_account: e.target.value })}
                                className="w-full px-1.5 py-1.5 rounded border border-slate-200 font-mono text-[11px] font-semibold text-slate-800 bg-white disabled:bg-slate-50 disabled:border-transparent outline-none focus:border-teal-500"
                              >
                                {ln.debit_account && !accountOptions.some((o) => o.code === ln.debit_account) && (
                                  <option value={ln.debit_account}>{ln.debit_account}</option>
                                )}
                                {accountOptions.map((opt) => (
                                  <option key={`d-${opt.code}`} value={opt.code}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="p-2">
                              <select
                                disabled={!isDraft}
                                value={ln.credit_account}
                                onChange={(e) => updateLine(idx, { credit_account: e.target.value })}
                                className="w-full px-1.5 py-1.5 rounded border border-slate-200 font-mono text-[11px] font-semibold text-slate-800 bg-white disabled:bg-slate-50 disabled:border-transparent outline-none focus:border-teal-500"
                              >
                                {ln.credit_account && !accountOptions.some((o) => o.code === ln.credit_account) && (
                                  <option value={ln.credit_account}>{ln.credit_account}</option>
                                )}
                                {accountOptions.map((opt) => (
                                  <option key={`c-${opt.code}`} value={opt.code}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="p-2 text-right">
                              {isDraft ? (
                                <input
                                  type="number"
                                  min="0"
                                  step="1"
                                  value={ln.amount}
                                  onChange={(e) => updateLine(idx, { amount: Number(e.target.value || 0) })}
                                  className="w-full px-2 py-1.5 rounded border border-slate-200 text-right font-mono font-bold tabular-nums bg-white outline-none focus:border-teal-500"
                                />
                              ) : (
                                <span className="font-mono font-bold tabular-nums text-slate-900">
                                  {formatVND(ln.amount)} ₫
                                </span>
                              )}
                            </td>
                            {isDraft && (
                              <td className="p-2 text-center">
                                <button
                                  type="button"
                                  disabled={formLines.length <= 1}
                                  onClick={() => removeLine(idx)}
                                  className="text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                                  title="Xóa dòng"
                                >
                                  <i className="ph ph-trash text-sm" />
                                </button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-slate-50 border-t border-slate-200">
                        <tr>
                          <td colSpan={4} className="p-2.5 text-right text-xs font-bold text-slate-600">
                            Tổng cộng chứng từ (Nợ = Có):
                          </td>
                          <td className="p-2.5 text-right font-mono font-bold text-sm text-teal-800 tabular-nums">
                            {formatVND(totalAmount)} ₫
                          </td>
                          {isDraft && <td />}
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer — Thanh hành động chuẩn MISA */}
        <div className="px-5 py-3.5 border-t border-slate-100 bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {voucher && isPosted && !isPeriodLocked && (
              <>
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={handleUnpost}
                  className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <i className="ph ph-lock-open text-sm" />
                  {busyAction === 'unpost' ? 'Đang bỏ ghi...' : 'Bỏ ghi (để sửa)'}
                </button>
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={handleDeleteDraft}
                  className="px-3 py-2 rounded-xl bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <i className="ph ph-trash text-sm" />
                  {busyAction === 'delete' ? 'Đang xóa...' : 'Bỏ ghi & Xóa (Trả về chưa HT)'}
                </button>
              </>
            )}

            {voucher && isPosted && isPeriodLocked && !voucher.is_reversed && (
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={handleReverseLockedPeriod}
                className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <i className="ph ph-arrow-counter-clockwise text-sm" />
                {busyAction === 'reverse' ? 'Đang ghi đảo...' : 'Kỳ đã khóa — Lập bút toán đảo (TT99)'}
              </button>
            )}

            {voucher && isDraft && (
              <>
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={handleSaveAndRepost}
                  className="px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <i className="ph ph-check-circle text-sm" />
                  {busyAction === 'save_repost' ? 'Đang ghi sổ...' : 'Lưu & Ghi sổ lại'}
                </button>
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={handleSaveDraftOnly}
                  className="px-3 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {busyAction === 'save_draft' ? 'Đang lưu...' : 'Chỉ lưu nháp'}
                </button>
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={handleDeleteDraft}
                  className="px-3 py-2 rounded-xl bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <i className="ph ph-trash text-sm" />
                  {busyAction === 'delete' ? 'Đang xóa...' : 'Xóa chứng từ'}
                </button>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 text-xs font-semibold cursor-pointer"
          >
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
}
