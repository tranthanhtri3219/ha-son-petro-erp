import React, { useState, useEffect, useMemo } from 'react';
import { sameStationId } from '../../services/stationInfrastructureService';

const getFuelCode = (fc) => String(fc?.item_code || fc?.fuel_code || fc?.code || '').trim();
const getFuelName = (fc) => String(fc?.item_name || fc?.fuel_name || fc?.name || '').trim();

const isActiveFuelOption = (fc, keepCategoryId = null) => {
  if (!fc) return false;
  if (keepCategoryId && String(fc.id) === String(keepCategoryId)) return true;
  if (fc.is_active === false) return false;
  const code = getFuelCode(fc).toUpperCase();
  const name = getFuelName(fc).toUpperCase();
  const type = String(fc.item_type || '').trim().toUpperCase();
  if (!code || code.startsWith('DV-') || code.startsWith('CCDC-') || type === 'DICH_VU' || type === 'CCDC') {
    return false;
  }
  // Ẩn Xăng E5 RON 92 (công ty chỉ kinh doanh Xăng E10 RON 95-III / 95-V và Dầu DO)
  if (/\bE5\b|E5[_-]?RON|RON\s*92|RON92|XANG-E5/.test(`${code} ${name}`)) return false;
  if (/^(RON|E10|DO[_-]|DIEZEL|DIESEL|XANG|DAU)/i.test(code)) return true;
  const group = String(fc.item_group || '').toUpperCase();
  if (group.includes('XĂNG DẦU') || group.includes('XANG DAU') || group.includes('FUEL')) return true;
  return Number(fc.env_tax_per_unit || fc.bvmt_tax_per_liter || 0) > 0;
};

export default function TankFormModal({
  isOpen,
  onClose,
  editingTank = null,
  stations = [],
  fuelCategories = [],
  pumpNozzles = [],
  tankLogs = [],
  onSaveTank,
}) {
  const isLockedStationAndFuel = useMemo(() => {
    if (!editingTank?.id) return false;
    const hasNozzles = (Array.isArray(pumpNozzles) ? pumpNozzles : []).some(
      (n) => sameStationId(n.tank_id, editingTank.id)
    );
    const hasLogs = (Array.isArray(tankLogs) ? tankLogs : []).some(
      (l) => sameStationId(l.tank_id, editingTank.id)
    );
    return hasNozzles || hasLogs;
  }, [editingTank?.id, pumpNozzles, tankLogs]);

  const [form, setForm] = useState({
    id: null,
    station_id: '',
    tank_code: '',
    tank_name: '',
    fuel_category_id: '',
    item_code: '',
    capacity_liters: 25000,
    current_book_liters: 0,
    dip_unit: 'MM',
    allowed_loss_percent: 0.12,
    is_active: true,
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const selectableFuels = useMemo(() => {
    const raw = Array.isArray(fuelCategories) ? fuelCategories : [];
    const filtered = raw.filter((fc) => isActiveFuelOption(fc, editingTank?.fuel_category_id));
    return filtered.length > 0 ? filtered : raw.filter((fc) => getFuelCode(fc) || getFuelName(fc));
  }, [fuelCategories, editingTank?.fuel_category_id]);

  useEffect(() => {
    if (!isOpen) return;
    setError('');
    if (editingTank) {
      const matchedFuel = selectableFuels.find(
        (fc) =>
          (editingTank.fuel_category_id && String(fc.id) === String(editingTank.fuel_category_id)) ||
          getFuelCode(fc).toUpperCase() === String(editingTank.item_code || editingTank.fuel_type || '').toUpperCase()
      );
      setForm({
        id: editingTank.id || null,
        station_id: editingTank.station_id || stations[0]?.id || '',
        tank_code: editingTank.tank_code || '',
        tank_name: editingTank.tank_name || '',
        fuel_category_id: editingTank.fuel_category_id || matchedFuel?.id || '',
        item_code: editingTank.item_code || getFuelCode(matchedFuel) || '',
        capacity_liters: Number(editingTank.capacity_liters ?? editingTank.max_capacity ?? 25000),
        current_book_liters: Number(editingTank.current_book_liters ?? 0),
        dip_unit: String(editingTank.dip_unit || 'MM').toUpperCase() === 'CM' ? 'CM' : 'MM',
        allowed_loss_percent: Number(editingTank.allowed_loss_percent ?? 0.12),
        is_active: editingTank.is_active !== false,
      });
    } else {
      const firstFuel = selectableFuels[0] || null;
      setForm({
        id: null,
        station_id: stations[0]?.id || '',
        tank_code: '',
        tank_name: '',
        fuel_category_id: firstFuel?.id || '',
        item_code: getFuelCode(firstFuel) || '',
        capacity_liters: 25000,
        current_book_liters: 0,
        dip_unit: 'MM',
        allowed_loss_percent: 0.12,
        is_active: true,
      });
    }
  }, [isOpen, editingTank, stations, selectableFuels]);

  if (!isOpen) return null;

  const handleFuelChange = (val) => {
    const matched = selectableFuels.find(
      (fc) => String(fc.id || getFuelCode(fc)) === String(val)
    );
    setForm((prev) => ({
      ...prev,
      fuel_category_id: matched?.id || '',
      item_code: getFuelCode(matched) || val,
    }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!form.station_id) {
      setError('Vui lòng chọn Trạm xăng sở hữu bồn chứa.');
      return;
    }
    if (!String(form.tank_code || '').trim() || !String(form.tank_name || '').trim()) {
      setError('Vui lòng nhập đầy đủ Mã bồn và Tên bồn chứa.');
      return;
    }
    if (!form.fuel_category_id && !form.item_code) {
      setError('Vui lòng chọn Mặt hàng xăng dầu từ danh mục.');
      return;
    }
    if (Number(form.capacity_liters) <= 0) {
      setError('Dung tích tối đa phải lớn hơn 0 Lít.');
      return;
    }
    if (Number(form.allowed_loss_percent) < 0) {
      setError('Định mức hao hụt (%) không được nhỏ hơn 0.');
      return;
    }

    setSaving(true);
    try {
      const matchedStation = stations.find((s) => sameStationId(s.id, form.station_id));
      const matchedFuel = selectableFuels.find(
        (fc) =>
          (form.fuel_category_id && String(fc.id) === String(form.fuel_category_id)) ||
          getFuelCode(fc).toUpperCase() === String(form.item_code || '').toUpperCase()
      );
      const res = await onSaveTank({
        ...form,
        fuel_name: getFuelName(matchedFuel) || form.item_code || '',
        station_code: matchedStation?.station_code || matchedStation?.code || '',
        station_name: matchedStation?.station_name || matchedStation?.name || '',
        max_capacity: Number(form.capacity_liters),
        capacity_liters: Number(form.capacity_liters),
        current_book_liters: Number(form.current_book_liters ?? 0),
        allowed_loss_percent: Number(form.allowed_loss_percent ?? 0),
      });
      if (!res?.ok) {
        setError(res?.error || 'Không thể lưu thông tin bồn chứa.');
        return;
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const selectedFuelValue = form.fuel_category_id || form.item_code || '';

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
      <div className="bg-white rounded-lg border border-slate-200 max-w-lg w-full overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900">
            {form.id ? 'Chỉnh sửa Bồn chứa xăng dầu' : 'Thêm Bồn chứa xăng dầu mới'}
          </h3>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600 cursor-pointer">
            <i className="ph ph-x text-lg"></i>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-3.5 text-xs">
          {error && (
            <div className="p-2.5 rounded-md bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
              {error}
            </div>
          )}

          {isLockedStationAndFuel && (
            <div className="p-2.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-[11px] flex items-start gap-2">
              <i className="ph ph-lock-simple text-sm mt-0.5 shrink-0"></i>
              <span>
                Bồn chứa này đã gắn vòi bơm hoặc đã phát sinh nhật ký đo bồn. Khóa không cho đổi <b>Trạm xăng</b> và <b>Mặt hàng</b> để bảo toàn toàn vẹn sổ kho.
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Trạm xăng *</label>
              <select
                value={form.station_id}
                disabled={isLockedStationAndFuel}
                title={isLockedStationAndFuel ? 'Không thể đổi trạm khi bồn đã gắn vòi bơm hoặc có nhật ký đo bồn' : ''}
                onChange={(e) => setForm((p) => ({ ...p, station_id: e.target.value }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md bg-white disabled:bg-slate-100 disabled:text-slate-500"
              >
                <option value="">-- Chọn trạm xăng --</option>
                {stations.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.station_code || st.code} — {st.station_name || st.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Mặt hàng xăng dầu *</label>
              <select
                value={selectedFuelValue}
                disabled={isLockedStationAndFuel}
                title={isLockedStationAndFuel ? 'Không thể đổi mặt hàng khi bồn đã gắn vòi bơm hoặc có nhật ký đo bồn' : ''}
                onChange={(e) => handleFuelChange(e.target.value)}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md bg-white disabled:bg-slate-100 disabled:text-slate-500"
              >
                <option value="">-- Chọn từ danh mục mặt hàng --</option>
                {selectableFuels.map((fc) => {
                  const code = getFuelCode(fc);
                  const name = getFuelName(fc);
                  const val = fc.id || code;
                  return (
                    <option key={val} value={val}>
                      {name || code}{code ? ` (${code})` : ''}
                    </option>
                  );
                })}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Mã bồn *</label>
              <input
                type="text"
                required
                placeholder="VD: B1-RON95"
                value={form.tank_code}
                onChange={(e) => setForm((p) => ({ ...p, tank_code: e.target.value }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md font-mono uppercase"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block font-semibold text-slate-700 mb-1">Tên bồn chứa *</label>
              <input
                type="text"
                required
                placeholder="VD: Bồn 1 - Xăng RON 95-III (25.000L)"
                value={form.tank_name}
                onChange={(e) => setForm((p) => ({ ...p, tank_name: e.target.value }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Dung tích tối đa (L) *</label>
              <input
                type="number"
                min="1"
                step="1"
                required
                value={form.capacity_liters}
                onChange={(e) => setForm((p) => ({ ...p, capacity_liters: e.target.value === '' ? '' : Number(e.target.value) }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md font-mono text-right"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Tồn sổ sách đầu (L)</label>
              <input
                type="number"
                step="0.001"
                value={form.current_book_liters}
                onChange={(e) => setForm((p) => ({ ...p, current_book_liters: e.target.value === '' ? 0 : Number(e.target.value) }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md font-mono text-right"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Đơn vị thước đo</label>
              <select
                value={form.dip_unit}
                onChange={(e) => setForm((p) => ({ ...p, dip_unit: e.target.value }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md bg-white font-semibold"
              >
                <option value="MM">MM (Milimet)</option>
                <option value="CM">CM (Centimet)</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Định mức hao hụt (%)</label>
              <input
                type="number"
                min="0"
                max="10"
                step="0.01"
                value={form.allowed_loss_percent}
                onChange={(e) =>
                  setForm((p) => ({
                    ...p,
                    allowed_loss_percent: e.target.value === '' ? '' : Number(e.target.value),
                  }))
                }
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md font-mono text-right"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-slate-200 rounded-md font-semibold text-slate-700 cursor-pointer"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 bg-[var(--teal)] text-white rounded-md font-semibold hover:opacity-95 cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Đang lưu...' : form.id ? 'Cập nhật Bồn' : 'Tạo Bồn chứa'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
