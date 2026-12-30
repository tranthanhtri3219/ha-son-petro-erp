import React, { useState, useMemo, useRef } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { getCurrentMonthVN, getLastDayOfMonth } from '../utils/vnDate';
import { reverseVoucherRpc } from '../services/voucherService';
import PrivateAttachmentPreview from './PrivateAttachmentPreview';

const fmtVnd = (n) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')} ₫`;
const fmtNum = (n) => Number(n || 0).toLocaleString('vi-VN', { maximumFractionDigits: 3 });

/**
 * BccTierSettlementPanel — Giao diện Quyết toán BCC bậc sản lượng lít chuẩn Migration 008 & 010
 * - Đọc hợp đồng thực từ `bcc_contracts` + `bcc_volume_tiers`
 * - Xem bảng tính từng bậc theo nhóm `(purpose_type, fuel_category_id)` (PROGRESSIVE / FLAT_SLAB)
 * - Nhập chi phí nhận về, đính kèm biên bản ký tá lên Private Bucket `erp-attachments` (KHÔNG Base64)
 * - Ghi sổ vào đúng 4 tiểu khoản `*-BCC` & hỗ trợ Ghi đảo chứng từ (`reverse_voucher_rpc` -> tự VOIDED quyết toán)
 */
export default function BccTierSettlementPanel() {
  const { userProfile } = useAuth();
  const {
    stations = [],
    bccContracts = [],
    bccSettlements = [],
    calculateBCCStationSettlement,
    postBCCStationSettlement,
    payoutBCCPartner,
    refreshAccountingPeriod,
    bankAccounts = [],
  } = useData();

  const activeContracts = useMemo(
    () => (Array.isArray(bccContracts) ? bccContracts : []).filter((c) => c.is_active !== false),
    [bccContracts]
  );

  const [selectedContractId, setSelectedContractId] = useState(() => activeContracts[0]?.id || '');
  const [periodMonth, setPeriodMonth] = useState(() => getCurrentMonthVN());
  const [vatRate, setVatRate] = useState(10);
  const [expenseItems, setExpenseItems] = useState([]);
  const [newExpLabel, setNewExpLabel] = useState('');
  const [newExpAmount, setNewExpAmount] = useState('');
  const [note, setNote] = useState('');
  const [minutesFile, setMinutesFile] = useState(null);
  const fileInputRef = useRef(null);

  const [submitting, setSubmitting] = useState(false);
  const [banner, setBanner] = useState({ type: '', text: '' });

  const activeContract = useMemo(
    () =>
      activeContracts.find((c) => String(c.id) === String(selectedContractId)) ||
      activeContracts[0] ||
      null,
    [activeContracts, selectedContractId]
  );

  const preview = useMemo(() => {
    if (!activeContract || typeof calculateBCCStationSettlement !== 'function') return null;
    return calculateBCCStationSettlement(activeContract.station_id, periodMonth, {
      periodFrom: `${periodMonth}-01`,
      periodTo: getLastDayOfMonth(periodMonth),
      receivedExpenseItems: expenseItems,
      vatRate: Number(vatRate || 0),
    });
  }, [activeContract, periodMonth, expenseItems, vatRate, calculateBCCStationSettlement]);

  const handleAddExpense = () => {
    const amt = Math.round(Number(newExpAmount || 0));
    if (!newExpLabel.trim() || amt <= 0) return;
    setExpenseItems((prev) => [...prev, { label: newExpLabel.trim(), amount: amt, tax_valid: true }]);
    setNewExpLabel('');
    setNewExpAmount('');
  };

  const handleSelectMinutesFile = (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 20 * 1024 * 1024) {
      setBanner({ type: 'error', text: 'Ảnh / PDF biên bản vượt quá giới hạn 20 MB.' });
      return;
    }
    setMinutesFile(f);
  };

  const handlePostSettlement = async () => {
    if (!activeContract) return;
    setSubmitting(true);
    setBanner({ type: '', text: '' });
    try {
      const res = await postBCCStationSettlement(
        {
          stationId: activeContract.station_id,
          contractId: activeContract.id,
          periodMonth,
          periodFrom: `${periodMonth}-01`,
          periodTo: getLastDayOfMonth(periodMonth),
          receivedExpenseItems: expenseItems,
          vatRate: Number(vatRate || 0),
          minutesPhotoFile: minutesFile,
          note: note.trim(),
        },
        userProfile
      );
      if (!res?.success) {
        setBanner({ type: 'error', text: res?.message || 'Ghi sổ quyết toán BCC thất bại.' });
      } else {
        setMinutesFile(null);
        setExpenseItems([]);
        setNote('');
        setBanner({ type: 'success', text: res.message || 'Đã ghi sổ quyết toán BCC thành công!' });
      }
    } catch (err) {
      setBanner({ type: 'error', text: err?.message || 'Lỗi khi ghi sổ quyết toán BCC.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handlePayout = async (settlement) => {
    setSubmitting(true);
    setBanner({ type: '', text: '' });
    try {
      const res = await payoutBCCPartner({
        settlementId: settlement.id,
        voucherNo: settlement.settlement_code,
        amount: Math.abs(Number(settlement.net_settlement_amount || 0)),
        bankAccount: bankAccounts?.[0]?.sub_account || '1121',
        partnerId: settlement.partner_id,
        partnerName: preview?.partnerName || 'Đối tác BCC',
        stationId: settlement.station_id,
      });
      setBanner({
        type: res?.success ? 'success' : 'error',
        text: res?.message || (res?.success ? 'Đã hạch toán thanh toán BCC.' : 'Lỗi thanh toán BCC.'),
      });
    } catch (err) {
      setBanner({ type: 'error', text: err?.message || 'Lỗi thanh toán BCC.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleReverseSettlement = async (settlement) => {
    if (!settlement?.voucher_id) return;
    setSubmitting(true);
    setBanner({ type: '', text: '' });
    try {
      const res = await reverseVoucherRpc(
        settlement.voucher_id,
        `Ghi đảo quyết toán BCC ${settlement.settlement_code}`
      );
      if (res.error) {
        setBanner({ type: 'error', text: res.error });
      } else {
        setBanner({
          type: 'success',
          text: `Đã ghi đảo chứng từ (${res.data?.voucher_no}). Quyết toán ${settlement.settlement_code} đã tự động chuyển VOIDED để lập lại!`,
        });
        await refreshAccountingPeriod?.({ silent: true });
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (activeContracts.length === 0) {
    return (
      <div className="bg-white rounded-xl border border-[var(--line)] p-6 text-center space-y-2">
        <i className="ph ph-handshake text-3xl text-slate-400" />
        <div className="text-sm font-bold text-slate-800">Chưa có Hợp đồng BCC nào đang hiệu lực</div>
        <p className="text-xs text-slate-500 max-w-md mx-auto">
          Hãy vào <strong>Cài đặt → Quản lý Trạm & Hợp đồng BCC</strong> để tạo hợp đồng bậc sản lượng lít và gắn 4 tiểu khoản TT99 (`5113-BCC`, `632-BCC`, `1388-BCC`, `33311-BCC`).
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {banner.text && (
        <div
          className={`p-3 rounded-lg border text-xs font-medium flex items-center justify-between ${
            banner.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-700'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner({ type: '', text: '' })} className="cursor-pointer">
            <i className="ph ph-x" />
          </button>
        </div>
      )}

      {/* Header & chọn Hợp đồng + Kỳ */}
      <div className="bg-white rounded-xl border border-[var(--line)] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <i className="ph ph-handshake text-amber-600 text-lg" />
              Quyết toán Hợp tác Kinh doanh (BCC) theo Bậc sản lượng lít
            </h3>
            <p className="text-xs text-slate-500">
              Tính trực tiếp từ `shift_logs` & `bcc_volume_tiers` theo nhóm `(Mục đích, Mặt hàng)` — Hạch toán đúng 4 tiểu khoản TT99
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={activeContract?.id || ''}
              onChange={(e) => setSelectedContractId(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-[var(--line)] bg-white font-semibold"
            >
              {activeContracts.map((c) => {
                const st = stations.find((s) => String(s.id) === String(c.station_id));
                return (
                  <option key={c.id} value={c.id}>
                    {st ? `${st.station_code || st.code} — ` : ''}
                    HĐ {c.contract_no} ({c.tier_calc_mode})
                  </option>
                );
              })}
            </select>
            <input
              type="month"
              value={periodMonth}
              onChange={(e) => setPeriodMonth(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-[var(--line)] bg-white font-mono"
            />
            <div className="flex items-center gap-1">
              <span className="text-slate-500">VAT:</span>
              <input
                type="number"
                min={0}
                max={100}
                value={vatRate}
                onChange={(e) => setVatRate(e.target.value)}
                className="w-16 px-2 py-1.5 rounded-lg border border-[var(--line)] bg-white font-mono text-right"
              />
              <span>%</span>
            </div>
          </div>
        </div>

        {/* 4 tiểu khoản TT99 + Chế độ hợp đồng */}
        {activeContract && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 text-xs">
            <div className="p-2.5 rounded-lg bg-slate-50 border border-[var(--line)]">
              <div className="text-[10px] text-slate-500 uppercase">Chế độ tính bậc</div>
              <div className="font-bold text-slate-900 mt-0.5">
                {activeContract.tier_calc_mode === 'FLAT_SLAB' ? 'FLAT_SLAB (Toàn bộ theo bậc)' : 'PROGRESSIVE (Lũy tiến từng bậc)'}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-[var(--line)]">
              <div className="text-[10px] text-slate-500 uppercase">Cơ chế chi phí khoán</div>
              <div className="font-bold text-slate-900 mt-0.5">{activeContract.expense_allocation_mode}</div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-[var(--line)]">
              <div className="text-[10px] text-slate-500 uppercase">TK Doanh thu / Thuế</div>
              <div className="font-mono font-bold text-teal-800 mt-0.5">
                {activeContract.revenue_account_code} / {activeContract.tax_account_code}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-[var(--line)]">
              <div className="text-[10px] text-slate-500 uppercase">TK Chi phí / Công nợ BCC</div>
              <div className="font-mono font-bold text-amber-800 mt-0.5">
                {activeContract.received_expense_account_code} / {activeContract.partner_clearing_account_code}
              </div>
            </div>
          </div>
        )}

        {/* Bảng chi tiết tính bậc sản lượng lít theo nhóm */}
        {preview && (
          <div className="border border-[var(--line)] rounded-lg overflow-hidden">
            <div className="px-3.5 py-2 bg-slate-50 border-b border-[var(--line)] flex items-center justify-between text-xs">
              <span className="font-bold text-slate-800">
                Bảng tính chi tiết từng bậc theo (Mục đích × Mặt hàng) — Tổng sản lượng: {fmtNum(preview.totalLiters)} L
              </span>
              <span className="font-bold text-teal-800">Doanh thu chia sẻ: {fmtVnd(preview.sharedRevenueAmount)}</span>
            </div>
            <div className="divide-y divide-slate-100 text-xs">
              {(preview.tierBreakdown || []).map((grp, gIdx) => (
                <div key={gIdx} className="p-3 space-y-1.5">
                  <div className="flex items-center justify-between font-bold text-slate-800">
                    <span>
                      Nhóm: <span className="text-teal-700">{grp.purpose_type}</span> • Mặt hàng:{' '}
                      <span className="font-mono">{grp.fuel_item_code || 'ALL'}</span> ({fmtNum(grp.group_liters)} L)
                    </span>
                    <span className="tabular-nums text-slate-900">{fmtVnd(grp.group_amount)}</span>
                  </div>
                  {(grp.tiers || []).length > 0 && (
                    <table className="w-full text-[11px] bg-slate-50/60 rounded">
                      <thead>
                        <tr className="text-slate-500">
                          <th className="text-left px-2 py-1">Bậc [Min, Max)</th>
                          <th className="text-right px-2 py-1">Lít trong bậc</th>
                          <th className="text-right px-2 py-1">Đơn giá (đ/L)</th>
                          <th className="text-right px-2 py-1">Thành tiền</th>
                        </tr>
                      </thead>
                      <tbody>
                        {grp.tiers.map((t, tIdx) => (
                          <tr key={tIdx} className="border-t border-slate-100">
                            <td className="px-2 py-1 font-mono">
                              [{fmtNum(t.min_liters)}, {t.max_liters === null ? '∞' : fmtNum(t.max_liters)})
                            </td>
                            <td className="px-2 py-1 text-right tabular-nums">{fmtNum(t.liters_in_tier)}</td>
                            <td className="px-2 py-1 text-right tabular-nums">{fmtNum(t.rate_vnd_per_liter)}</td>
                            <td className="px-2 py-1 text-right tabular-nums font-semibold">{fmtVnd(t.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Chi phí nhận về + Ảnh biên bản Private Storage */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="p-3 rounded-lg bg-slate-50 border border-[var(--line)] space-y-2">
            <div className="font-bold text-slate-800">Chi phí khoán / nhận về từ đối tác</div>
            <div className="flex gap-1.5">
              <input
                type="text"
                placeholder="Nội dung chi phí (điện, nước...)"
                value={newExpLabel}
                onChange={(e) => setNewExpLabel(e.target.value)}
                className="flex-1 px-2 py-1.5 rounded border border-[var(--line)] bg-white"
              />
              <input
                type="number"
                placeholder="Số tiền"
                value={newExpAmount}
                onChange={(e) => setNewExpAmount(e.target.value)}
                className="w-28 px-2 py-1.5 rounded border border-[var(--line)] bg-white text-right"
              />
              <button
                type="button"
                onClick={handleAddExpense}
                className="px-2.5 py-1.5 rounded bg-slate-800 text-white font-semibold cursor-pointer"
              >
                +
              </button>
            </div>
            {expenseItems.length > 0 && (
              <ul className="space-y-1">
                {expenseItems.map((it, idx) => (
                  <li key={idx} className="flex items-center justify-between bg-white px-2.5 py-1 rounded border border-slate-200">
                    <span>{it.label}</span>
                    <span className="flex items-center gap-2 font-mono font-semibold">
                      {fmtVnd(it.amount)}
                      <button
                        type="button"
                        onClick={() => setExpenseItems((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-rose-600 cursor-pointer"
                      >
                        ×
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="p-3 rounded-lg bg-slate-50 border border-[var(--line)] space-y-2.5">
            <div className="font-bold text-slate-800">Ảnh / PDF Biên bản Quyết toán ký tá (Private Storage)</div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,application/pdf"
              className="hidden"
              onChange={handleSelectMinutesFile}
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-3 py-1.5 rounded-lg border border-[var(--line)] bg-white hover:bg-slate-100 font-semibold cursor-pointer"
              >
                <i className="ph ph-upload-simple mr-1" />
                Chọn file biên bản (≤ 5MB)
              </button>
              {minutesFile && (
                <span className="text-[11px] text-teal-800 font-semibold truncate">
                  {minutesFile.name} ({Math.round(minutesFile.size / 1024)} KB)
                </span>
              )}
            </div>
            <input
              type="text"
              placeholder="Ghi chú kỳ quyết toán..."
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded border border-[var(--line)] bg-white"
            />
          </div>
        </div>

        {/* Tổng kết & Nút Ghi sổ */}
        {preview && (
          <div className="p-3.5 rounded-xl bg-teal-50/70 border border-teal-200 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap gap-5">
              <div>
                <div className="text-slate-500">Doanh thu BCC</div>
                <div className="font-bold text-slate-900 tabular-nums">{fmtVnd(preview.sharedRevenueAmount)}</div>
              </div>
              <div>
                <div className="text-slate-500">VAT ({preview.vatRate}%)</div>
                <div className="font-bold text-blue-800 tabular-nums">{fmtVnd(preview.vatAmount)}</div>
              </div>
              <div>
                <div className="text-slate-500">Chi phí nhận về</div>
                <div className="font-bold text-amber-800 tabular-nums">{fmtVnd(preview.receivedExpenseTotal)}</div>
              </div>
              <div>
                <div className="text-teal-800 font-bold">Thực thanh toán ròng</div>
                <div className="text-base font-extrabold text-teal-900 tabular-nums">
                  {fmtVnd(preview.netSettlementAmount)}
                </div>
              </div>
            </div>
            <button
              type="button"
              disabled={submitting || Number(preview.sharedRevenueAmount || 0) <= 0}
              onClick={handlePostSettlement}
              className="px-4 py-2 rounded-lg text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'Đang ghi sổ...' : 'Ghi sổ Quyết toán BCC'}
            </button>
          </div>
        )}
      </div>

      {/* Lịch sử Quyết toán BCC đã ghi sổ trên DB */}
      <div className="bg-white rounded-xl border border-[var(--line)] overflow-hidden">
        <div className="px-4 py-3 bg-slate-50 border-b border-[var(--line)] text-xs font-bold text-slate-800">
          Lịch sử Quyết toán BCC ({bccSettlements.length} kỳ)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50/70 border-b border-[var(--line)] text-slate-600">
              <tr>
                <th className="text-left px-3 py-2">Số biên bản</th>
                <th className="text-left px-3 py-2">Kỳ</th>
                <th className="text-right px-3 py-2">Sản lượng (L)</th>
                <th className="text-right px-3 py-2">Thực thanh toán</th>
                <th className="text-left px-3 py-2">Trạng thái</th>
                <th className="text-right px-3 py-2">Biên bản / Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {bccSettlements.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-slate-500">
                    Chưa có biên bản quyết toán BCC nào trong kỳ này.
                  </td>
                </tr>
              ) : (
                bccSettlements.map((st) => (
                  <tr key={st.id}>
                    <td className="px-3 py-2 font-mono font-bold text-slate-900">{st.settlement_code}</td>
                    <td className="px-3 py-2 tabular-nums">
                      {st.period_from} → {st.period_to}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtNum(st.total_liters)}</td>
                    <td className="px-3 py-2 text-right tabular-nums font-bold text-teal-800">
                      {fmtVnd(st.net_settlement_amount)}
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          st.status === 'VOIDED'
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-emerald-100 text-emerald-700'
                        }`}
                      >
                        {st.status}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {st.minutes_photo_path && (
                          <PrivateAttachmentPreview
                            storagePath={st.minutes_photo_path}
                            compact
                            label="Biên bản"
                          />
                        )}
                        {st.status === 'POSTED' && !st.payout_voucher_id && (
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => handlePayout(st)}
                            className="px-2 py-1 rounded text-[11px] font-semibold bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                          >
                            Thanh toán
                          </button>
                        )}
                        {st.status === 'POSTED' && st.voucher_id && (
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => handleReverseSettlement(st)}
                            className="px-2 py-1 rounded text-[11px] font-semibold border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 cursor-pointer"
                          >
                            Ghi đảo
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
