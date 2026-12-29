import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import SearchableSelect from './SearchableSelect';
import CurrencyInput from './CurrencyInput';
import { createCreditTransactionRemote } from '../services/b2bCreditService';
import { isSupabaseMode } from '../utils/dataMode';
import { getTodayVN } from '../utils/vnDate';
import { sameStationId } from '../services/stationInfrastructureService';

const FUEL_OPTIONS = [
  { code: 'DO_005S', label: 'Dầu DO 0,05S-II' },
  { code: 'RON95_III', label: 'Xăng E10 RON 95-III' },
  { code: 'RON95_V', label: 'Xăng E10 RON 95-V' },
  { code: 'DO_0001S', label: 'Dầu DO 0,001S-V' },
];

const fmtVnd = (n) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')} ₫`;

/**
 * QuickFuelPickupModal — Form ghi nhanh Phiếu lấy nhiên liệu B2B (Xe đổ công nợ) tại quầy/điện thoại:
 *  - Nhân viên trực bơm ghi trong 10 giây ngay khi xe đổ xong & ký sổ tay
 *  - Gõ Tiền (VNĐ) tự quy đổi ra Lít hoặc gõ Lít tự quy đổi ra Tiền (VNĐ)
 *  - Nút "Lưu & Ghi tiếp xe khác" giúp nhập liên tiếp nhiều xe không cần đóng/mở lại
 *  - Khi đến giờ chốt ca M16, bấm "Kéo công nợ B2B trong ca" là tự hút toàn bộ phiếu này vào Mục III!
 */
export default function QuickFuelPickupModal({
  isOpen = false,
  onClose,
  defaultStationId = '',
  defaultDate = '',
  onSaved,
}) {
  const { userProfile } = useAuth();
  const {
    stations = [],
    creditCustomers = [],
    partners = [],
    currentRetailPrices = {},
    getStationRetailPrice,
    recordCreditTransaction,
    refreshData,
    companyId,
  } = useData();

  const initialStationId =
    userProfile?.station_id || defaultStationId || stations?.[0]?.id || '';

  const [stationId, setStationId] = useState(initialStationId);
  const [txDate, setTxDate] = useState(() => defaultDate || getTodayVN());
  const [customerKey, setCustomerKey] = useState('');
  const [fuelType, setFuelType] = useState('DO_005S');
  const [unitPrice, setUnitPrice] = useState(0);
  const [liters, setLiters] = useState('');
  const [amount, setAmount] = useState(0);
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [driverName, setDriverName] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [recentCount, setRecentCount] = useState(0);

  useEffect(() => {
    if (!isOpen) return;
    const stId = userProfile?.station_id || defaultStationId || stations?.[0]?.id || '';
    setStationId(stId);
    setTxDate(defaultDate || getTodayVN());
    setErrorMsg('');
    setSuccessMsg('');
    const p =
      typeof getStationRetailPrice === 'function'
        ? Number(getStationRetailPrice('DO_005S', stId) || 0)
        : Number(currentRetailPrices?.DO_005S || 0);
    setUnitPrice(p);
  }, [isOpen, defaultStationId, defaultDate, userProfile?.station_id, stations, getStationRetailPrice, currentRetailPrices]);

  // Danh sách khách hàng B2B (ưu tiên hiện khách thuộc trạm đang chọn lên đầu + hỗ trợ tìm theo short_name/MST)
  const customerChoices = useMemo(() => {
    const partnerById = new Map((Array.isArray(partners) ? partners : []).map((p) => [String(p.id), p]));
    const partnerByCode = new Map(
      (Array.isArray(partners) ? partners : [])
        .filter((p) => p?.partner_code || p?.tax_code)
        .map((p) => [String(p.tax_code || p.partner_code).trim(), p])
    );

    const list = [];
    const seen = new Set();

    (Array.isArray(creditCustomers) ? creditCustomers : []).forEach((c) => {
      if (!c || c.is_active === false) return;
      const pObj = (c.partner_id && partnerById.get(String(c.partner_id))) || partnerByCode.get(String(c.tax_code || c.customer_code || '').trim()) || null;
      const codeKey = String(c.tax_code || c.customer_code || c.id).trim().toUpperCase();
      if (seen.has(codeKey)) return;
      seen.add(codeKey);
      const shortName = pObj?.short_name || '';
      const fullName = c.company_name || c.customer_name || pObj?.partner_name || '';
      const sameSt = Boolean(stationId && (sameStationId(c.station_id, stationId) || sameStationId(pObj?.station_id, stationId)));
      list.push({
        value: String(c.id),
        b2bCustomerId: c.id,
        partnerId: c.partner_id || pObj?.id || null,
        stationId: c.station_id || pObj?.station_id || null,
        sameStation: sameSt,
        fullName,
        shortName,
        taxCode: c.tax_code || pObj?.tax_code || '',
        label: shortName ? `${shortName} — ${fullName}` : fullName,
        sublabel: `${c.tax_code || c.customer_code || ''}${sameSt ? ' • Trạm này' : ''}`,
        keywords: `${shortName} ${fullName} ${c.tax_code || ''} ${c.customer_code || ''}`,
      });
    });

    (Array.isArray(partners) ? partners : []).forEach((p) => {
      if (!p || p.is_active === false) return;
      const pType = String(p.partner_type || '').toUpperCase();
      if (!p.is_customer && pType !== 'CUSTOMER' && pType !== 'BOTH') return;
      const codeKey = String(p.tax_code || p.partner_code || p.id).trim().toUpperCase();
      if (codeKey === 'KHACH_LE' || seen.has(codeKey)) return;
      seen.add(codeKey);
      const shortName = p.short_name || '';
      const fullName = p.partner_name || p.name || '';
      const sameSt = Boolean(stationId && sameStationId(p.station_id, stationId));
      list.push({
        value: `partner:${p.id}`,
        b2bCustomerId: null,
        partnerId: p.id,
        stationId: p.station_id || null,
        sameStation: sameSt,
        fullName,
        shortName,
        taxCode: p.tax_code || '',
        label: shortName ? `${shortName} — ${fullName}` : fullName,
        sublabel: `${p.tax_code || p.partner_code || ''}${sameSt ? ' • Trạm này' : ''}`,
        keywords: `${shortName} ${fullName} ${p.tax_code || ''} ${p.partner_code || ''}`,
      });
    });

    return list.sort((a, b) => {
      if (a.sameStation !== b.sameStation) return a.sameStation ? -1 : 1;
      return a.label.localeCompare(b.label, 'vi');
    });
  }, [creditCustomers, partners, stationId]);

  const selectedCustomer = useMemo(
    () => customerChoices.find((c) => c.value === customerKey) || null,
    [customerChoices, customerKey]
  );

  if (!isOpen) return null;

  const handleFuelChange = (nextFuel) => {
    setFuelType(nextFuel);
    const p =
      typeof getStationRetailPrice === 'function'
        ? Number(getStationRetailPrice(nextFuel, stationId) || 0)
        : Number(currentRetailPrices?.[nextFuel] || 0);
    setUnitPrice(p);
    if (p > 0 && Number(liters) > 0) {
      setAmount(Math.round(Number(liters) * p));
    } else if (p > 0 && Number(amount) > 0) {
      setLiters(String(Number((Number(amount) / p).toFixed(2))));
    }
  };

  const handleLitersChange = (val) => {
    setLiters(val);
    const num = Number(val || 0);
    if (num >= 0 && unitPrice > 0) {
      setAmount(Math.round(num * unitPrice));
    }
  };

  const handleAmountChange = (val) => {
    const num = Number(val || 0);
    setAmount(num);
    if (num >= 0 && unitPrice > 0) {
      setLiters(String(Number((num / unitPrice).toFixed(2))));
    }
  };

  const submitPickup = async (keepOpenForNext = false) => {
    setErrorMsg('');
    setSuccessMsg('');
    if (!selectedCustomer) {
      setErrorMsg('Vui lòng chọn Khách hàng công nợ B2B (gõ tên nhanh như Con Ong, Á Châu, Danh Ngọc...).');
      return;
    }
    if (!Number(amount || 0) || Number(amount) <= 0) {
      setErrorMsg('Vui lòng nhập Số tiền (VNĐ) hoặc Số lít đổ lớn hơn 0.');
      return;
    }
    setSaving(true);
    try {
      const targetCompanyId = companyId || userProfile?.company_id;
      const fuelLabel = FUEL_OPTIONS.find((f) => f.code === fuelType)?.label || fuelType;
      const cleanNote = [
        fuelLabel,
        vehiclePlate ? `Xe ${vehiclePlate.trim().toUpperCase()}` : '',
        driverName ? `Tài xế: ${driverName.trim()}` : '',
        note ? note.trim() : '',
      ]
        .filter(Boolean)
        .join(' • ');

      let savedRecord = null;
      if (isSupabaseMode()) {
        savedRecord = await createCreditTransactionRemote({
          company_id: targetCompanyId,
          station_id: stationId || null,
          b2b_customer_id: selectedCustomer.b2bCustomerId || null,
          partner_id: selectedCustomer.partnerId || null,
          tx_type: 'CREDIT_SALE',
          tx_date: txDate || getTodayVN(),
          amount: Math.round(Number(amount || 0)),
          liters: Number(liters || 0),
          vehicle_plate: vehiclePlate.trim().toUpperCase() || null,
          driver_name: driverName.trim() || null,
          note: cleanNote,
          created_by: userProfile?.id || null,
          idempotency_key: `pickup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        });
      } else if (typeof recordCreditTransaction === 'function') {
        savedRecord = await recordCreditTransaction({
          customer_id: selectedCustomer.b2bCustomerId || selectedCustomer.partnerId,
          station_id: stationId,
          tx_type: 'FUEL_PICKUP',
          tx_date: txDate || getTodayVN(),
          fuel_type: fuelType,
          volume_liters: Number(liters || 0),
          unit_price: Number(unitPrice || 0),
          amount: Math.round(Number(amount || 0)),
          vehicle_plate: vehiclePlate.trim().toUpperCase(),
          receiver_name: driverName.trim(),
          note: cleanNote,
        });
      }

      const normalizedSaved = {
        ...(savedRecord || {}),
        customer_id: selectedCustomer.b2bCustomerId || selectedCustomer.partnerId,
        b2b_customer_id: selectedCustomer.b2bCustomerId || null,
        partner_id: selectedCustomer.partnerId || null,
        company_name: selectedCustomer.fullName,
        short_name: selectedCustomer.shortName,
        fuel_type: fuelType,
        volume_liters: Number(liters || 0),
        amount: Math.round(Number(amount || 0)),
        vehicle_plate: vehiclePlate.trim().toUpperCase(),
        driver_name: driverName.trim(),
        tx_date: txDate || getTodayVN(),
      };

      onSaved?.(normalizedSaved);
      refreshData?.();
      setRecentCount((c) => c + 1);

      if (keepOpenForNext) {
        setSuccessMsg(
          `✓ Đã lưu phiếu ${selectedCustomer.shortName || selectedCustomer.fullName}${vehiclePlate ? ` (${vehiclePlate.toUpperCase()})` : ''}: ${fmtVnd(amount)} (${liters || 0} L). Sẵn sàng ghi xe tiếp theo!`
        );
        setVehiclePlate('');
        setDriverName('');
        setLiters('');
        setAmount(0);
        setNote('');
      } else {
        onClose?.();
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Không thể lưu phiếu lấy nhiên liệu B2B.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-[#12232B]/45 z-[60] flex items-center justify-center p-3 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-2xl overflow-hidden my-4">
        <div className="px-5 py-3.5 bg-teal-700 text-white flex items-center justify-between gap-2">
          <div>
            <div className="text-[11px] font-semibold text-teal-100 uppercase tracking-wider">
              Sổ công nợ nhanh tại trụ bơm (Mobile / PC)
            </div>
            <h3 className="text-base font-bold flex items-center gap-2">
              <i className="ph ph-gas-pump" />
              Ghi Phiếu Lấy Hàng B2B (Xe đổ nợ)
              {recentCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-white/20 text-[11px] font-mono">
                  +{recentCount} phiếu
                </span>
              )}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-white/15 flex items-center justify-center cursor-pointer"
          >
            <i className="ph ph-x text-lg" />
          </button>
        </div>

        <div className="p-4 sm:p-5 space-y-3.5 text-xs">
          {errorMsg && (
            <div className="px-3 py-2 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-semibold flex items-center gap-2">
              <i className="ph-fill ph-warning-circle text-base shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
          {successMsg && (
            <div className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold flex items-center gap-2">
              <i className="ph-fill ph-check-circle text-base shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">Cửa hàng / Trạm</label>
              <select
                value={stationId}
                disabled={Boolean(userProfile?.station_id)}
                onChange={(e) => setStationId(e.target.value)}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-xl text-xs font-semibold bg-white"
              >
                {stations.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.station_code} — {s.station_name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">Ngày đổ hàng *</label>
              <input
                type="date"
                value={txDate}
                onChange={(e) => setTxDate(e.target.value)}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-xl text-xs font-mono font-semibold bg-white"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">
              Khách hàng công nợ B2B * <span className="font-normal text-slate-400">(Gõ nhanh: Con Ong, Á Châu, Danh Ngọc...)</span>
            </label>
            <SearchableSelect
              size="sm"
              value={customerKey}
              placeholder="-- Chọn hoặc gõ tên khách B2B --"
              searchPlaceholder="Gõ tên gọi nhanh, tên cty hoặc MST..."
              dropdownMinWidth={340}
              options={customerChoices}
              onChange={(val) => setCustomerKey(val)}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">Mặt hàng</label>
              <select
                value={fuelType}
                onChange={(e) => handleFuelChange(e.target.value)}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-xl text-xs font-semibold bg-white"
              >
                {FUEL_OPTIONS.map((f) => (
                  <option key={f.code} value={f.code}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">Đơn giá (đ/Lít)</label>
              <CurrencyInput
                value={unitPrice}
                onChange={(val) => {
                  const p = Number(val || 0);
                  setUnitPrice(p);
                  if (p > 0 && Number(liters) > 0) setAmount(Math.round(Number(liters) * p));
                }}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 p-3 rounded-xl bg-teal-50/60 border border-teal-100">
            <div>
              <label className="block text-[11px] font-bold text-teal-900 mb-1">Số tiền đổ (VNĐ) *</label>
              <CurrencyInput
                value={amount}
                onChange={handleAmountChange}
                placeholder="VD: 1500000"
                className="font-bold text-teal-900"
              />
              <span className="text-[10px] text-teal-700 mt-0.5 block">Gõ tiền → tự tính Lít</span>
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Số lượng (Lít)</label>
              <input
                type="number"
                step="0.01"
                inputMode="decimal"
                value={liters}
                onChange={(e) => handleLitersChange(e.target.value)}
                placeholder="VD: 67.11"
                className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-right font-mono font-bold bg-white"
              />
              <span className="text-[10px] text-slate-500 mt-0.5 block">Hoặc gõ Lít → tự tính Tiền</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                Biển số xe <span className="font-normal text-slate-400">(không bắt buộc)</span>
              </label>
              <input
                type="text"
                value={vehiclePlate}
                onChange={(e) => setVehiclePlate(e.target.value.toUpperCase())}
                placeholder="VD: 50H-750.47"
                className="w-full px-2.5 py-2 border border-slate-200 rounded-xl text-xs font-mono font-bold uppercase"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                Tài xế ký nhận <span className="font-normal text-slate-400">(tùy chọn)</span>
              </label>
              <input
                type="text"
                value={driverName}
                onChange={(e) => setDriverName(e.target.value)}
                placeholder="Tên tài xế / số phiếu giấy..."
                className="w-full px-2.5 py-2 border border-slate-200 rounded-xl text-xs"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">Ghi chú thêm</label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="VD: Khách ký sổ tay trang 12, chờ xuất HĐ..."
              className="w-full px-2.5 py-2 border border-slate-200 rounded-xl text-xs"
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl border border-slate-200 text-slate-700 font-semibold hover:bg-slate-50 cursor-pointer"
            >
              Đóng
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => submitPickup(true)}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <i className={`ph ${saving ? 'ph-spinner animate-spin' : 'ph-plus-circle'}`} />
              Lưu & Ghi tiếp xe khác
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => submitPickup(false)}
              className="px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <i className="ph ph-check" />
              Lưu & Đóng
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
