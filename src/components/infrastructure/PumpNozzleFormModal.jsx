import React, { useState, useEffect, useMemo } from 'react';
import { sameStationId } from '../../services/stationInfrastructureService';

export default function PumpNozzleFormModal({
  isOpen,
  onClose,
  station,
  editingNozzle = null,
  tanks = [],
  existingCount = 0,
  onSaveNozzle,
}) {
  // Chỉ lọc các bồn chứa thuộc đúng trạm đang thao tác (chống đấu nối chéo trạm)
  const stationTanks = useMemo(
    () =>
      (Array.isArray(tanks) ? tanks : []).filter(
        (t) =>
          t.is_active !== false &&
          (sameStationId(t.station_id, station?.id) ||
            (station?.station_code && t.station_code === station.station_code))
      ),
    [tanks, station?.id, station?.station_code]
  );

  const [form, setForm] = useState({
    id: null,
    pump_code: 'P1',
    nozzle_code: 'V1',
    nozzle_name: '',
    tank_id: '',
    is_internal: false,
    initial_elec_meter: 0,
    initial_mech_meter: 0,
    meter_max_value: 999999.999,
    sort_order: 1,
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setError('');
    if (editingNozzle) {
      setForm({
        id: editingNozzle.id || null,
        pump_code: editingNozzle.pump_code || editingNozzle.pump_id || 'P1',
        nozzle_code: editingNozzle.nozzle_code || editingNozzle.nozzle_id || 'V1',
        nozzle_name: editingNozzle.nozzle_name || editingNozzle.name || '',
        tank_id: editingNozzle.tank_id || stationTanks[0]?.id || '',
        is_internal: Boolean(editingNozzle.is_internal),
        initial_elec_meter: Number(editingNozzle.initial_elec_meter ?? 0),
        initial_mech_meter: Number(editingNozzle.initial_mech_meter ?? 0),
        meter_max_value: Number(editingNozzle.meter_max_value ?? 999999.999),
        sort_order: Number(editingNozzle.sort_order ?? 1),
      });
    } else {
      const nextIdx = existingCount + 1;
      setForm({
        id: null,
        pump_code: `P${Math.ceil(nextIdx / 2)}`,
        nozzle_code: `V${nextIdx}`,
        nozzle_name: '',
        tank_id: stationTanks[0]?.id || '',
        is_internal: false,
        initial_elec_meter: 0,
        initial_mech_meter: 0,
        meter_max_value: 999999.999,
        sort_order: nextIdx,
      });
    }
  }, [isOpen, editingNozzle, existingCount, stationTanks]);

  const selectedTank = useMemo(
    () => stationTanks.find((t) => sameStationId(t.id, form.tank_id)) || null,
    [stationTanks, form.tank_id]
  );

  if (!isOpen || !station) return null;

  const inheritedFuelCode = selectedTank?.item_code || selectedTank?.fuel_type || '';
  const inheritedFuelName = selectedTank?.fuel_name || inheritedFuelCode || 'Chưa chọn bồn chứa';

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!String(form.pump_code || '').trim() || !String(form.nozzle_code || '').trim()) {
      setError('Vui lòng nhập Mã trụ bơm và Mã vòi bơm.');
      return;
    }
    if (!form.tank_id || !selectedTank) {
      setError('Bắt buộc chọn Bồn chứa cấp nguồn thuộc đúng trạm này.');
      return;
    }
    if (Number(form.meter_max_value) <= 0) {
      setError('Ngưỡng quay vòng đồng hồ phải lớn hơn 0.');
      return;
    }

    setSaving(true);
    try {
      const res = await onSaveNozzle({
        id: form.id,
        station_id: station.id,
        station_code: station.station_code || station.code,
        tank_id: selectedTank.id,
        pump_code: String(form.pump_code).trim().toUpperCase(),
        pump_id: String(form.pump_code).trim().toUpperCase(),
        nozzle_code: String(form.nozzle_code).trim().toUpperCase(),
        nozzle_id: String(form.nozzle_code).trim().toUpperCase(),
        nozzle_name:
          String(form.nozzle_name || '').trim() ||
          `Trụ ${String(form.pump_code).trim().toUpperCase()} - Vòi ${String(form.nozzle_code).trim().toUpperCase()} (${inheritedFuelCode})`,
        name:
          String(form.nozzle_name || '').trim() ||
          `Trụ ${String(form.pump_code).trim().toUpperCase()} - Vòi ${String(form.nozzle_code).trim().toUpperCase()} (${inheritedFuelCode})`,
        item_code: inheritedFuelCode,
        fuel_type: inheritedFuelCode,
        is_internal: Boolean(form.is_internal),
        initial_elec_meter: Number(form.initial_elec_meter ?? 0),
        initial_mech_meter: Number(form.initial_mech_meter ?? 0),
        meter_max_value: Number(form.meter_max_value ?? 999999.999),
        sort_order: Number(form.sort_order ?? 1),
        is_active: true,
      });
      if (!res?.ok) {
        setError(res?.error || 'Không thể lưu trụ/vòi bơm.');
        return;
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
      <div className="bg-white rounded-lg border border-slate-200 max-w-lg w-full overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              {form.id ? 'Chỉnh sửa Trụ / Vòi bơm' : 'Thêm Vòi bơm & Đấu nối Bồn chứa'}
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Trạm: <b>{station.station_code || station.code}</b> — {station.station_name || station.name}
            </p>
          </div>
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

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Mã Trụ (pump_code) *</label>
              <input
                type="text"
                required
                placeholder="P1"
                value={form.pump_code}
                onChange={(e) => setForm((p) => ({ ...p, pump_code: e.target.value }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md font-mono font-bold uppercase"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Mã Vòi (nozzle_code) *</label>
              <input
                type="text"
                required
                placeholder="V1"
                value={form.nozzle_code}
                onChange={(e) => setForm((p) => ({ ...p, nozzle_code: e.target.value }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md font-mono font-bold uppercase"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Thứ tự hiển thị</label>
              <input
                type="number"
                min="0"
                value={form.sort_order}
                onChange={(e) => setForm((p) => ({ ...p, sort_order: Number(e.target.value || 0) }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md font-mono text-right"
              />
            </div>
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">Tên mô tả vòi bơm</label>
            <input
              type="text"
              placeholder="VD: Trụ 1 - Vòi 1 (Xăng RON 95-III)"
              value={form.nozzle_name}
              onChange={(e) => setForm((p) => ({ ...p, nozzle_name: e.target.value }))}
              className="w-full px-2.5 py-2 border border-slate-200 rounded-md"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Bồn chứa cấp nguồn (chỉ trạm này) *</label>
              {stationTanks.length === 0 ? (
                <div className="p-2 bg-amber-50 border border-amber-200 text-amber-900 rounded-md text-[11px]">
                  Trạm này chưa có bồn chứa nào. Vui lòng sang Tab <b>2. Barem Bồn & Hao hụt</b> để tạo Bồn chứa trước.
                </div>
              ) : (
                <select
                  value={form.tank_id}
                  onChange={(e) => setForm((p) => ({ ...p, tank_id: e.target.value }))}
                  className="w-full px-2.5 py-2 border border-slate-200 rounded-md bg-white font-medium"
                >
                  <option value="">-- Chọn bồn chứa của trạm --</option>
                  {stationTanks.map((t) => (
                    <option key={t.id} value={t.id}>
                      [{t.tank_code || t.id}] {t.tank_name}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Mặt hàng xăng dầu (kế thừa từ Bồn)
              </label>
              <div className="w-full px-2.5 py-2 border border-slate-200 rounded-md bg-slate-50 text-slate-700 flex items-center justify-between">
                <span className="font-semibold truncate">{inheritedFuelName}</span>
                {inheritedFuelCode && (
                  <span className="px-1.5 py-0.5 rounded bg-[var(--teal-soft)] text-[var(--teal)] font-mono text-[11px] font-bold shrink-0 ml-2">
                    {inheritedFuelCode}
                  </span>
                )}
              </div>
            </div>
          </div>

          <label className="flex items-center gap-2 p-2.5 bg-slate-50 border border-slate-200 rounded-md cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(form.is_internal)}
              onChange={(e) => setForm((p) => ({ ...p, is_internal: e.target.checked }))}
              className="rounded text-[var(--teal)]"
            />
            <div>
              <span className="font-semibold text-slate-800 block">
                Vòi cấp phát nội bộ CPNB (<code>is_internal</code>)
              </span>
              <span className="text-[11px] text-slate-500">
                Đơn giá bán tự động = 0 đ (không tính doanh thu 5111), sản lượng vẫn trừ tồn bồn vật lý.
              </span>
            </div>
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Số điện tử đầu</label>
              <input
                type="number"
                min="0"
                step="0.001"
                value={form.initial_elec_meter}
                onChange={(e) => setForm((p) => ({ ...p, initial_elec_meter: Number(e.target.value || 0) }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md font-mono text-right"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Số cơ đầu</label>
              <input
                type="number"
                min="0"
                step="0.001"
                value={form.initial_mech_meter}
                onChange={(e) => setForm((p) => ({ ...p, initial_mech_meter: Number(e.target.value || 0) }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md font-mono text-right"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Ngưỡng quay vòng đồng hồ</label>
              <input
                type="number"
                min="1"
                step="0.001"
                value={form.meter_max_value}
                onChange={(e) => setForm((p) => ({ ...p, meter_max_value: Number(e.target.value || 999999.999) }))}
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
              Hủy bỏ
            </button>
            <button
              type="submit"
              disabled={saving || stationTanks.length === 0}
              className="px-4 py-2 bg-[var(--teal)] text-white rounded-md font-semibold hover:opacity-95 cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Đang lưu...' : form.id ? 'Lưu cập nhật' : 'Lưu vào sơ đồ'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
