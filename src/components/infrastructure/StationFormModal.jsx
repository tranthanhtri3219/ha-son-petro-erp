import React, { useState, useEffect } from 'react';
import {
  normalizeOwnershipType,
  normalizeStationRegionZone,
} from '../../services/stationInfrastructureService';
import CurrencyInput from '../CurrencyInput';

export default function StationFormModal({
  isOpen,
  onClose,
  editingStation = null,
  onSaveStation,
}) {
  const [form, setForm] = useState({
    id: null,
    station_code: '',
    station_name: '',
    ownership_type: 'OWNED',
    region_zone: 1,
    safe_cash_limit: 60000000,
    default_qr_bank_account: '1121.VCB',
    phone: '',
    manager_name: '',
    address: '',
    version: null,
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setError('');
    if (editingStation) {
      setForm({
        id: editingStation.id || null,
        station_code: editingStation.station_code || editingStation.code || '',
        station_name: editingStation.station_name || editingStation.name || '',
        ownership_type: normalizeOwnershipType(editingStation.ownership_type),
        region_zone: normalizeStationRegionZone(editingStation),
        safe_cash_limit: Number(editingStation.safe_cash_limit ?? 60000000),
        default_qr_bank_account: editingStation.default_qr_bank_account || '1121.VCB',
        phone: editingStation.phone || '',
        manager_name: editingStation.manager_name || '',
        address: editingStation.address || '',
        version: editingStation.version ?? null,
      });
    } else {
      setForm({
        id: null,
        station_code: '',
        station_name: '',
        ownership_type: 'OWNED',
        region_zone: 1,
        safe_cash_limit: 60000000,
        default_qr_bank_account: '1121.VCB',
        phone: '',
        manager_name: '',
        address: '',
        version: null,
      });
    }
  }, [isOpen, editingStation]);

  if (!isOpen) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!String(form.station_code || '').trim() || !String(form.station_name || '').trim()) {
      setError('Vui lòng nhập đầy đủ Mã Trạm và Tên Trạm xăng.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        station_code: String(form.station_code).trim().toUpperCase(),
        station_name: String(form.station_name).trim(),
        ownership_type: normalizeOwnershipType(form.ownership_type),
        region_zone: Number(form.region_zone) === 2 ? 2 : 1,
        price_zone: Number(form.region_zone) === 2 ? 'ZONE_2' : 'ZONE_1',
        safe_cash_limit: Number(form.safe_cash_limit ?? 60000000),
        default_qr_bank_account: String(form.default_qr_bank_account || '').trim(),
        phone: String(form.phone || '').trim(),
        manager_name: String(form.manager_name || '').trim(),
        address: String(form.address || '').trim(),
        ...(form.version !== null && form.version !== undefined ? { version: form.version } : {}),
      };
      const res = await onSaveStation(form.id, payload);
      if (res && res.ok === false) {
        setError(res.error || res.message || 'Không thể lưu thông tin trạm.');
        return;
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/45 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-lg max-w-lg w-full border border-slate-200 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900">
            {form.id ? 'Chỉnh sửa Trạm xăng' : 'Thêm Trạm xăng mới'}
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

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Mã Trạm *</label>
              <input
                type="text"
                required
                disabled={Boolean(form.id)}
                placeholder="VD: HSP-CH01"
                value={form.station_code}
                onChange={(e) => setForm((p) => ({ ...p, station_code: e.target.value }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md font-mono uppercase disabled:bg-slate-100 disabled:text-slate-500"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block font-semibold text-slate-700 mb-1">Tên Trạm Xăng *</label>
              <input
                type="text"
                required
                placeholder="VD: Cửa hàng Xăng dầu Hà Sơn 01"
                value={form.station_name}
                onChange={(e) => setForm((p) => ({ ...p, station_name: e.target.value }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Mô hình sở hữu *</label>
              <select
                value={form.ownership_type}
                onChange={(e) => setForm((p) => ({ ...p, ownership_type: e.target.value }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md bg-white font-semibold"
              >
                <option value="OWNED">Sở hữu trực tiếp (OWNED)</option>
                <option value="BCC">Hợp tác Kinh doanh (BCC)</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Vùng giá áp dụng *</label>
              <select
                value={form.region_zone}
                onChange={(e) => setForm((p) => ({ ...p, region_zone: Number(e.target.value) }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md bg-white font-semibold"
              >
                <option value={1}>Vùng 1 (Đô thị / TP.HCM)</option>
                <option value={2}>Vùng 2 (Xa cảng / Tỉnh lẻ +2%)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Hạn mức két sắt an toàn (VNĐ)</label>
              <CurrencyInput
                min={0}
                value={form.safe_cash_limit}
                onChange={(val) => setForm((p) => ({ ...p, safe_cash_limit: val }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md font-mono font-semibold"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">TK Ngân hàng nhận QR mặc định</label>
              <input
                type="text"
                placeholder="VD: 1121.VCB"
                value={form.default_qr_bank_account}
                onChange={(e) => setForm((p) => ({ ...p, default_qr_bank_account: e.target.value }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Cửa hàng trưởng phụ trách</label>
              <input
                type="text"
                value={form.manager_name}
                onChange={(e) => setForm((p) => ({ ...p, manager_name: e.target.value }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Số điện thoại trạm</label>
              <input
                type="text"
                value={form.phone}
                onChange={(e) => setForm((p) => ({ ...p, phone: e.target.value }))}
                className="w-full px-2.5 py-2 border border-slate-200 rounded-md"
              />
            </div>
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">Địa chỉ trạm</label>
            <input
              type="text"
              value={form.address}
              onChange={(e) => setForm((p) => ({ ...p, address: e.target.value }))}
              className="w-full px-2.5 py-2 border border-slate-200 rounded-md"
            />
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
              className="px-4 py-2 bg-[#0F5C63] text-white rounded-md font-semibold hover:bg-[#0B474D] cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Đang lưu...' : form.id ? 'Lưu cập nhật' : 'Tạo trạm mới'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
