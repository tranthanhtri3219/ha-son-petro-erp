import React, { useState, useMemo, useEffect } from 'react';
import { TT99_CHART_OF_ACCOUNTS } from '../../data/tt99ChartOfAccounts';
import {
  sameStationId,
  validateBccVolumeTiersNoOverlap,
} from '../../services/stationInfrastructureService';
import CurrencyInput from '../CurrencyInput';
import { getTodayVN } from '../../utils/vnDate';

const PURPOSE_OPTIONS = [
  { value: 'ALL', label: 'Tất cả kênh bán' },
  { value: 'RETAIL', label: 'Bán lẻ trụ bơm' },
  { value: 'B2B', label: 'Hợp đồng B2B' },
  { value: 'INTERNAL', label: 'Nội bộ (CPNB)' },
  { value: 'WHOLESALE', label: 'Bán buôn' },
  { value: 'OTHER', label: 'Khác (tự nhập nhãn)' },
];

const SETTLEMENT_CYCLE_OPTIONS = [
  { value: 'MONTHLY', label: 'Đối chiếu hàng tháng' },
  { value: 'QUARTERLY', label: 'Đối chiếu hàng quý' },
  { value: 'SEMI_ANNUAL', label: 'Đối chiếu 6 tháng' },
  { value: 'CUSTOM', label: 'Theo đợt / biên bản riêng' },
];

const EXPENSE_MODE_OPTIONS = [
  { value: 'ACTUAL_REIMBURSEMENT', label: 'Nhận chi phí thực tế theo chứng từ hợp lệ' },
  { value: 'FIXED_CAP', label: 'Khoán trần chi phí vận hành' },
  { value: 'PROPORTIONAL', label: 'Phân bổ theo tỷ lệ doanh thu / sản lượng' },
  { value: 'NONE', label: 'Không nhận chi phí từ đối tác' },
];

function buildInitialContractForm(station, existingContract) {
  return {
    id: existingContract?.id || null,
    station_id: station?.id || '',
    partner_id: existingContract?.partner_id || '',
    contract_no: existingContract?.contract_no || '',
    contract_name: existingContract?.contract_name || '',
    effective_from: existingContract?.effective_from || getTodayVN(),
    effective_to: existingContract?.effective_to || '',
    tier_calc_mode: existingContract?.tier_calc_mode === 'FLAT_SLAB' ? 'FLAT_SLAB' : 'PROGRESSIVE',
    settlement_cycle: existingContract?.settlement_cycle || 'MONTHLY',
    expense_allocation_mode: existingContract?.expense_allocation_mode || 'ACTUAL_REIMBURSEMENT',
    expense_policy_note: existingContract?.expense_policy_note || '',
    revenue_account_code: existingContract?.revenue_account_code || '5113-BCC',
    received_expense_account_code: existingContract?.received_expense_account_code || '632-BCC',
    partner_clearing_account_code: existingContract?.partner_clearing_account_code || '1388-BCC',
    tax_account_code: existingContract?.tax_account_code || '33311-BCC',
    is_active: existingContract?.is_active !== false,
  };
}

function buildInitialTiers(existingContract) {
  const src = existingContract?.tiers || existingContract?.bcc_volume_tiers || [];
  if (!Array.isArray(src) || src.length === 0) return [];
  return src.map((t, idx) => ({
    _key: t.id || `tier-${idx}-${Date.now()}`,
    id: t.id || null,
    purpose_type: String(t.purpose_type || 'ALL').toUpperCase(),
    purpose_label: t.purpose_label || '',
    fuel_category_id: t.fuel_category_id || '',
    tier_order: Number(t.tier_order ?? idx + 1),
    min_liters: Number(t.min_liters ?? 0),
    max_liters: t.max_liters === null || t.max_liters === undefined || t.max_liters === '' ? '' : Number(t.max_liters),
    rate_vnd_per_liter: Number(t.rate_vnd_per_liter ?? 0),
    note: t.note || '',
    is_active: t.is_active !== false,
  }));
}

export default function StationBccSection({
  station,
  bccContracts = [],
  partners = [],
  chartOfAccounts = [],
  fuelCategories = [],
  onSaveContractWithTiers,
  onToggleContractActive,
  onQuickCreatePartner,
}) {
  const stationContracts = useMemo(
    () => (Array.isArray(bccContracts) ? bccContracts : []).filter((c) => sameStationId(c.station_id, station?.id)),
    [bccContracts, station?.id]
  );

  const activeContract = useMemo(
    () => stationContracts.find((c) => c.is_active !== false) || stationContracts[0] || null,
    [stationContracts]
  );

  const [form, setForm] = useState(() => buildInitialContractForm(station, activeContract));
  const [tiers, setTiers] = useState(() => buildInitialTiers(activeContract));
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState({ type: '', text: '' });

  // Quick Create Partner Modal
  const [showPartnerModal, setShowPartnerModal] = useState(false);
  const [partnerSaving, setPartnerSaving] = useState(false);
  const [partnerErr, setPartnerErr] = useState('');
  const [partnerForm, setPartnerForm] = useState({
    partnerCode: '',
    partnerName: '',
    taxCode: '',
    phone: '',
    address: '',
    partnerType: 'BOTH',
  });

  useEffect(() => {
    setForm(buildInitialContractForm(station, activeContract));
    setTiers(buildInitialTiers(activeContract));
  }, [station?.id, activeContract?.id, activeContract?.updated_at]);

  // Hợp nhất danh mục tài khoản từ Supabase chart_of_accounts (ưu tiên) với TT99_CHART_OF_ACCOUNTS
  const accountOptions = useMemo(() => {
    const dbAccounts = Array.isArray(chartOfAccounts) && chartOfAccounts.length > 0
      ? chartOfAccounts.map((a) => ({
          code: a.account_code || a.code,
          name: a.account_name || a.name || '',
        }))
      : TT99_CHART_OF_ACCOUNTS.map((a) => ({ code: a.code, name: a.name }));
    const seen = new Set();
    return dbAccounts.filter((a) => {
      if (!a.code || seen.has(a.code)) return false;
      seen.add(a.code);
      return true;
    });
  }, [chartOfAccounts]);

  const filterAccounts = (prefixes, fallbackCode) => {
    const list = accountOptions.filter((a) => prefixes.some((p) => String(a.code).startsWith(p)));
    if (fallbackCode && !list.some((a) => a.code === fallbackCode)) {
      list.unshift({ code: fallbackCode, name: `Tiểu khoản ${fallbackCode}` });
    }
    return list;
  };

  const revenueAccounts = useMemo(() => filterAccounts(['511', '711'], form.revenue_account_code), [accountOptions, form.revenue_account_code]);
  const expenseAccounts = useMemo(() => filterAccounts(['632', '641', '642', '811'], form.received_expense_account_code), [accountOptions, form.received_expense_account_code]);
  const clearingAccounts = useMemo(() => filterAccounts(['138', '338', '131', '331'], form.partner_clearing_account_code), [accountOptions, form.partner_clearing_account_code]);
  const taxAccounts = useMemo(() => filterAccounts(['333'], form.tax_account_code), [accountOptions, form.tax_account_code]);

  const tierValidation = useMemo(() => validateBccVolumeTiersNoOverlap(tiers), [tiers]);

  const handleAddTier = () => {
    const last = tiers[tiers.length - 1];
    const nextMin = last && last.max_liters !== '' && last.max_liters !== null ? Number(last.max_liters) : 0;
    setTiers((prev) => [
      ...prev,
      {
        _key: `tier-${Date.now()}-${prev.length}`,
        id: null,
        purpose_type: 'ALL',
        purpose_label: '',
        fuel_category_id: '',
        tier_order: prev.length + 1,
        min_liters: nextMin,
        max_liters: '',
        rate_vnd_per_liter: 0,
        note: '',
        is_active: true,
      },
    ]);
  };

  const handleUpdateTier = (idx, field, val) => {
    setTiers((prev) =>
      prev.map((row, i) => (i === idx ? { ...row, [field]: val } : row))
    );
  };

  const handleRemoveTier = (idx) => {
    setTiers((prev) => prev.filter((_, i) => i !== idx).map((r, i) => ({ ...r, tier_order: i + 1 })));
  };

  const handleSaveContract = async () => {
    setBanner({ type: '', text: '' });
    if (!form.partner_id) {
      setBanner({ type: 'error', text: 'Vui lòng chọn Đối tác BCC (hoặc bấm + Thêm nhanh Đối tác).' });
      return;
    }
    if (!String(form.contract_no || '').trim()) {
      setBanner({ type: 'error', text: 'Vui lòng nhập Số Hợp đồng BCC.' });
      return;
    }
    if (!form.effective_from) {
      setBanner({ type: 'error', text: 'Vui lòng nhập Ngày hiệu lực từ.' });
      return;
    }
    if (!tierValidation.valid) {
      setBanner({ type: 'error', text: tierValidation.message });
      return;
    }

    setSaving(true);
    try {
      const normalizedTiers = tiers.map((t, idx) => ({
        ...t,
        tier_order: idx + 1,
        fuel_category_id: t.fuel_category_id || null,
        min_liters: Number(t.min_liters ?? 0),
        max_liters: t.max_liters === '' || t.max_liters === null || t.max_liters === undefined ? null : Number(t.max_liters),
        rate_vnd_per_liter: Number(t.rate_vnd_per_liter ?? 0),
      }));
      const res = await onSaveContractWithTiers({
        contract: { ...form, station_id: station.id },
        tiers: normalizedTiers,
      });
      if (!res?.ok) {
        setBanner({ type: 'error', text: res?.error || 'Không thể lưu Hợp đồng BCC.' });
      } else {
        setBanner({ type: 'success', text: 'Đã lưu Hợp đồng BCC & Bảng bậc sản lượng lít lên hệ thống.' });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async () => {
    if (!form.id || !onToggleContractActive) return;
    setSaving(true);
    try {
      const nextActive = !form.is_active;
      const res = await onToggleContractActive(form.id, nextActive);
      if (!res?.ok) {
        setBanner({ type: 'error', text: res?.error || 'Không thể đổi trạng thái hợp đồng BCC.' });
      } else {
        setForm((p) => ({ ...p, is_active: nextActive }));
        setBanner({ type: 'success', text: nextActive ? 'Đã kích hoạt lại Hợp đồng BCC.' : 'Đã ngừng áp dụng Hợp đồng BCC.' });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleQuickPartnerSubmit = async (e) => {
    e.preventDefault();
    setPartnerErr('');
    if (!partnerForm.partnerName.trim()) {
      setPartnerErr('Vui lòng nhập Tên đối tác.');
      return;
    }
    setPartnerSaving(true);
    try {
      const res = await onQuickCreatePartner(partnerForm);
      if (!res?.ok) {
        setPartnerErr(res?.error || 'Không thể tạo đối tác mới.');
        return;
      }
      if (res.data?.id) {
        setForm((prev) => ({ ...prev, partner_id: res.data.id }));
      }
      setShowPartnerModal(false);
      setPartnerForm({ partnerCode: '', partnerName: '', taxCode: '', phone: '', address: '', partnerType: 'BOTH' });
      setBanner({ type: 'success', text: `Đã thêm đối tác "${res.data?.partner_name || partnerForm.partnerName}" và chọn cho hợp đồng BCC.` });
    } finally {
      setPartnerSaving(false);
    }
  };

  return (
    <div className="p-3.5 bg-amber-50/50 border border-amber-200 rounded-[var(--radius-md)] space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-amber-200/70">
        <div className="flex items-center gap-2">
          <i className="ph ph-handshake text-amber-700 text-base"></i>
          <span className="text-xs font-bold text-amber-950">
            Hợp đồng BCC bậc lít & Tiểu khoản hạch toán (TT99/2025/TT-BTC)
          </span>
          {form.id && (
            <span
              className={`text-[11px] font-semibold px-2 py-0.5 rounded-[var(--radius-sm)] ${
                form.is_active ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
              }`}
            >
              {form.is_active ? 'Đang hiệu lực' : 'Ngừng áp dụng'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 text-[11px] font-mono text-amber-800">
          <span className="px-2 py-0.5 bg-white border border-amber-200 rounded">
            DT: {form.revenue_account_code}
          </span>
          <span className="px-2 py-0.5 bg-white border border-amber-200 rounded">
            CP: {form.received_expense_account_code}
          </span>
          <span className="px-2 py-0.5 bg-white border border-amber-200 rounded">
            CN: {form.partner_clearing_account_code}
          </span>
          <span className="px-2 py-0.5 bg-white border border-amber-200 rounded">
            GTGT: {form.tax_account_code}
          </span>
        </div>
      </div>

      {banner.text && (
        <div
          className={`px-3 py-2 rounded-lg text-xs font-semibold border ${
            banner.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-700'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Hàng 1: Đối tác + Số HĐ + Tên HĐ */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 text-xs">
        <div className="md:col-span-5">
          <div className="flex items-center justify-between mb-1">
            <label className="text-slate-700 font-semibold">Đối tác BCC *</label>
            <button
              type="button"
              onClick={() => {
                setPartnerErr('');
                setShowPartnerModal(true);
              }}
              className="text-[11px] font-bold text-[var(--teal)] hover:underline flex items-center gap-0.5 cursor-pointer"
            >
              <i className="ph ph-plus-circle"></i> + Thêm nhanh Đối tác
            </button>
          </div>
          <select
            value={form.partner_id}
            onChange={(e) => setForm((p) => ({ ...p, partner_id: e.target.value }))}
            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-800 font-medium"
          >
            <option value="">-- Chọn đối tác từ danh mục --</option>
            {(Array.isArray(partners) ? partners : []).map((pt) => (
              <option key={pt.id} value={pt.id}>
                {pt.partner_code ? `[${pt.partner_code}] ` : ''}
                {pt.partner_name || pt.name}
                {pt.tax_code ? ` (MST: ${pt.tax_code})` : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="md:col-span-3">
          <label className="block text-slate-700 font-semibold mb-1">Số Hợp đồng BCC *</label>
          <input
            type="text"
            value={form.contract_no}
            onChange={(e) => setForm((p) => ({ ...p, contract_no: e.target.value }))}
            placeholder="VD: BCC-02/2026/HSP"
            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-800 font-mono"
          />
        </div>

        <div className="md:col-span-4">
          <label className="block text-slate-700 font-semibold mb-1">Tên Hợp đồng / Mô tả</label>
          <input
            type="text"
            value={form.contract_name}
            onChange={(e) => setForm((p) => ({ ...p, contract_name: e.target.value }))}
            placeholder="Hợp tác khai thác bán lẻ xăng dầu..."
            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-800"
          />
        </div>
      </div>

      {/* Hàng 2: Hiệu lực, Cách tính bậc, Chu kỳ đối chiếu, Quy tắc chi phí */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5 text-xs">
        <div>
          <label className="block text-slate-700 font-semibold mb-1">Hiệu lực từ *</label>
          <input
            type="date"
            value={form.effective_from}
            onChange={(e) => setForm((p) => ({ ...p, effective_from: e.target.value }))}
            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-800"
          />
        </div>
        <div>
          <label className="block text-slate-700 font-semibold mb-1">Hiệu lực đến (để trống = vô hạn)</label>
          <input
            type="date"
            value={form.effective_to}
            onChange={(e) => setForm((p) => ({ ...p, effective_to: e.target.value }))}
            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-800"
          />
        </div>
        <div>
          <label className="block text-slate-700 font-semibold mb-1">Cách tính bậc sản lượng</label>
          <select
            value={form.tier_calc_mode}
            onChange={(e) => setForm((p) => ({ ...p, tier_calc_mode: e.target.value }))}
            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-800 font-medium"
          >
            <option value="PROGRESSIVE">Lũy tiến từng phần (Progressive)</option>
            <option value="FLAT_SLAB">Áp bậc đạt được toàn phần (Flat Slab)</option>
          </select>
        </div>
        <div>
          <label className="block text-slate-700 font-semibold mb-1">Chu kỳ đối chiếu</label>
          <select
            value={form.settlement_cycle}
            onChange={(e) => setForm((p) => ({ ...p, settlement_cycle: e.target.value }))}
            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-800"
          >
            {SETTLEMENT_CYCLE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Hàng 3: Quy tắc chi phí + Ghi chú biên bản đối chiếu */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 text-xs">
        <div className="md:col-span-5">
          <label className="block text-slate-700 font-semibold mb-1">Quy tắc chi phí nhận về</label>
          <select
            value={form.expense_allocation_mode}
            onChange={(e) => setForm((p) => ({ ...p, expense_allocation_mode: e.target.value }))}
            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-800"
          >
            {EXPENSE_MODE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>
        <div className="md:col-span-7">
          <label className="block text-slate-700 font-semibold mb-1">Ghi chú biên bản đối chiếu / chi phí</label>
          <input
            type="text"
            value={form.expense_policy_note}
            onChange={(e) => setForm((p) => ({ ...p, expense_policy_note: e.target.value }))}
            placeholder="VD: Đối chiếu chốt ngày 05 hàng tháng, kèm bảng kê HĐĐT & chi phí điện nước..."
            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-800"
          />
        </div>
      </div>

      {/* Hàng 4: 4 Dropdown tiểu khoản TT99 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs pt-1">
        <div>
          <label className="block text-slate-700 font-semibold mb-1">TK Doanh thu BCC (TT99)</label>
          <select
            value={form.revenue_account_code}
            onChange={(e) => setForm((p) => ({ ...p, revenue_account_code: e.target.value }))}
            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-800 font-mono"
          >
            {revenueAccounts.map((a) => (
              <option key={a.code} value={a.code}>{a.code} — {a.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-slate-700 font-semibold mb-1">TK Chi phí nhận về BCC</label>
          <select
            value={form.received_expense_account_code}
            onChange={(e) => setForm((p) => ({ ...p, received_expense_account_code: e.target.value }))}
            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-800 font-mono"
          >
            {expenseAccounts.map((a) => (
              <option key={a.code} value={a.code}>{a.code} — {a.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-slate-700 font-semibold mb-1">TK Công nợ đối chiếu BCC</label>
          <select
            value={form.partner_clearing_account_code}
            onChange={(e) => setForm((p) => ({ ...p, partner_clearing_account_code: e.target.value }))}
            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-800 font-mono"
          >
            {clearingAccounts.map((a) => (
              <option key={a.code} value={a.code}>{a.code} — {a.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-slate-700 font-semibold mb-1">TK Thuế GTGT BCC</label>
          <select
            value={form.tax_account_code}
            onChange={(e) => setForm((p) => ({ ...p, tax_account_code: e.target.value }))}
            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-800 font-mono"
          >
            {taxAccounts.map((a) => (
              <option key={a.code} value={a.code}>{a.code} — {a.name}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Bảng bậc sản lượng lít (bcc_volume_tiers) */}
      <div className="space-y-2 pt-2 border-t border-amber-200/70">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="text-xs font-bold text-slate-800">
              Bảng bậc sản lượng lít (Khoảng nửa mở <code>[Từ lít, Đến lít)</code>)
            </span>
            <p className="text-[11px] text-slate-500">
              Để trống ô <b>Đến lít</b> cho bậc cao nhất (không giới hạn ∞). Hệ thống tự kiểm tra chống chồng lấn.
            </p>
          </div>
          <button
            type="button"
            onClick={handleAddTier}
            className="px-2.5 py-1 bg-white border border-amber-300 text-amber-900 rounded-md text-xs font-semibold hover:bg-amber-100 flex items-center gap-1 cursor-pointer"
          >
            <i className="ph ph-plus"></i> Thêm bậc lít
          </button>
        </div>

        {!tierValidation.valid && (
          <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-300 text-rose-800 text-xs font-semibold flex items-center gap-2">
            <i className="ph ph-warning-circle text-base shrink-0"></i>
            <span>Cảnh báo chồng lấn bậc: {tierValidation.message}</span>
          </div>
        )}

        <div className="overflow-x-auto bg-white border border-amber-200/80 rounded-lg">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-amber-50/70 text-slate-700 font-semibold border-b border-amber-200/70">
              <tr>
                <th className="py-2 px-2.5 w-10">Bậc</th>
                <th className="py-2 px-2.5">Mục đích / Kênh bán</th>
                <th className="py-2 px-2.5">Mặt hàng</th>
                <th className="py-2 px-2.5 text-right">Từ lít (&gt;=)</th>
                <th className="py-2 px-2.5 text-right">Đến lít (&lt;)</th>
                <th className="py-2 px-2.5 text-right">Đơn giá (đ/L)</th>
                <th className="py-2 px-2.5 w-10 text-center">Xóa</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {tiers.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-5 text-center text-slate-400">
                    Chưa khai báo bậc sản lượng lít nào. Nhấn <b>+ Thêm bậc lít</b> để cấu hình đơn giá theo sản lượng.
                  </td>
                </tr>
              ) : (
                tiers.map((row, idx) => (
                  <tr key={row._key || idx} className="hover:bg-slate-50/70">
                    <td className="py-1.5 px-2.5 font-mono font-bold text-slate-500">#{idx + 1}</td>
                    <td className="py-1.5 px-2.5 space-y-1">
                      <select
                        value={row.purpose_type}
                        onChange={(e) => handleUpdateTier(idx, 'purpose_type', e.target.value)}
                        className="w-full px-2 py-1 border border-slate-200 rounded bg-white text-xs"
                      >
                        {PURPOSE_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                      </select>
                      {row.purpose_type === 'OTHER' && (
                        <input
                          type="text"
                          value={row.purpose_label || ''}
                          onChange={(e) => handleUpdateTier(idx, 'purpose_label', e.target.value)}
                          placeholder="Nhãn mục đích tùy chọn..."
                          className="w-full px-2 py-1 border border-slate-200 rounded text-[11px]"
                        />
                      )}
                    </td>
                    <td className="py-1.5 px-2.5">
                      <select
                        value={row.fuel_category_id || ''}
                        onChange={(e) => handleUpdateTier(idx, 'fuel_category_id', e.target.value)}
                        className="w-full px-2 py-1 border border-slate-200 rounded bg-white text-xs"
                      >
                        <option value="">Tất cả mặt hàng</option>
                        {(Array.isArray(fuelCategories) ? fuelCategories : []).map((fc) => (
                          <option key={fc.id || fc.item_code || fc.code} value={fc.id || ''}>
                            {fc.item_name || fc.fuel_name || fc.name || 'Mặt hàng'} ({fc.item_code || fc.fuel_code || fc.code || ''})
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-1.5 px-2.5 text-right">
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={row.min_liters}
                        onChange={(e) => handleUpdateTier(idx, 'min_liters', e.target.value === '' ? 0 : Number(e.target.value))}
                        className="w-28 px-2 py-1 border border-slate-200 rounded text-right font-mono"
                      />
                    </td>
                    <td className="py-1.5 px-2.5 text-right">
                      <input
                        type="number"
                        min="0"
                        step="1"
                        placeholder="∞ Không giới hạn"
                        value={row.max_liters === null ? '' : row.max_liters}
                        onChange={(e) => handleUpdateTier(idx, 'max_liters', e.target.value === '' ? '' : Number(e.target.value))}
                        className="w-32 px-2 py-1 border border-slate-200 rounded text-right font-mono"
                      />
                    </td>
                    <td className="py-1.5 px-2.5 text-right">
                      <CurrencyInput
                        min={0}
                        value={row.rate_vnd_per_liter}
                        onChange={(val) => handleUpdateTier(idx, 'rate_vnd_per_liter', val)}
                        className="w-28 px-2 py-1 border border-slate-200 rounded text-right font-mono font-bold text-teal-800"
                      />
                    </td>
                    <td className="py-1.5 px-2.5 text-center">
                      <button
                        type="button"
                        onClick={() => handleRemoveTier(idx)}
                        className="text-rose-500 hover:text-rose-700 p-1 cursor-pointer"
                        title="Xóa bậc này"
                      >
                        <i className="ph ph-trash text-sm"></i>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          {form.id && (
            <button
              type="button"
              disabled={saving}
              onClick={handleToggleActive}
              className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 rounded-md text-xs font-semibold hover:bg-slate-50 cursor-pointer disabled:opacity-50"
            >
              {form.is_active ? 'Ngừng áp dụng HĐ' : 'Kích hoạt lại HĐ'}
            </button>
          )}
          <button
            type="button"
            disabled={saving || !tierValidation.valid}
            onClick={handleSaveContract}
            className="px-4 py-1.5 bg-[var(--teal)] text-white rounded-md text-xs font-semibold hover:opacity-95 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <i className="ph ph-floppy-disk"></i>
            {saving ? 'Đang lưu...' : 'Lưu Hợp đồng BCC & Bậc lít'}
          </button>
        </div>
      </div>

      {/* Modal Thêm nhanh Đối tác */}
      {showPartnerModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-slate-200 max-w-md w-full overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900">Thêm nhanh Đối tác BCC</h4>
              <button
                type="button"
                onClick={() => setShowPartnerModal(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>
            <form onSubmit={handleQuickPartnerSubmit} className="p-5 space-y-3 text-xs">
              {partnerErr && (
                <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-700 rounded-md font-semibold">
                  {partnerErr}
                </div>
              )}
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Mã đối tác (tự sinh nếu trống)</label>
                  <input
                    type="text"
                    value={partnerForm.partnerCode}
                    onChange={(e) => setPartnerForm((p) => ({ ...p, partnerCode: e.target.value }))}
                    placeholder="VD: DT-THIENAN"
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Mã số thuế</label>
                  <input
                    type="text"
                    value={partnerForm.taxCode}
                    onChange={(e) => setPartnerForm((p) => ({ ...p, taxCode: e.target.value }))}
                    placeholder="3502419888"
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-md font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Tên Đối tác / Doanh nghiệp *</label>
                <input
                  type="text"
                  required
                  value={partnerForm.partnerName}
                  onChange={(e) => setPartnerForm((p) => ({ ...p, partnerName: e.target.value }))}
                  placeholder="CÔNG TY TNHH TM VẬN TẢI..."
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-md"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Số điện thoại</label>
                  <input
                    type="text"
                    value={partnerForm.phone}
                    onChange={(e) => setPartnerForm((p) => ({ ...p, phone: e.target.value }))}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Phân loại đối tác</label>
                  <select
                    value={partnerForm.partnerType}
                    onChange={(e) => setPartnerForm((p) => ({ ...p, partnerType: e.target.value }))}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-md bg-white"
                  >
                    <option value="BOTH">Cả KH & NCC (BCC)</option>
                    <option value="SUPPLIER">Nhà cung cấp</option>
                    <option value="CUSTOMER">Khách hàng</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Địa chỉ</label>
                <input
                  type="text"
                  value={partnerForm.address}
                  onChange={(e) => setPartnerForm((p) => ({ ...p, address: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-md"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowPartnerModal(false)}
                  className="px-3.5 py-1.5 border border-slate-200 rounded-md font-semibold text-slate-700 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={partnerSaving}
                  className="px-4 py-1.5 bg-[var(--teal)] text-white rounded-md font-semibold hover:opacity-95 cursor-pointer disabled:opacity-50"
                >
                  {partnerSaving ? 'Đang lưu...' : 'Lưu & Chọn Đối tác'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
