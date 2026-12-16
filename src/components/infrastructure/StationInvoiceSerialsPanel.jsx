import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CHANNEL_TYPE_OPTIONS,
  normalizeInvoiceSerial,
  fetchStationInvoiceSerials,
  upsertStationInvoiceSerialRemote,
  deleteStationInvoiceSerialRemote,
  relinkSalesInvoicesBySerialsRemote,
} from '../../services/stationAllocationService';
import { Button, Badge } from '../ui/IndustrialUI';

const CHANNEL_LABEL_MAP = {
  POS_RETAIL: 'Trụ bơm / MTT',
  B2B_CONTRACT: 'Hóa đơn B2B',
  MIXED: 'Hỗn hợp',
};

/**
 * StationInvoiceSerialsPanel — Cấu hình Ánh xạ Ký hiệu / Mẫu Hóa đơn bán ra theo từng Cửa hàng
 * Ví dụ: CH22 gắn 2 ký hiệu, CH18 gắn 3 ký hiệu -> tự động phân tách Doanh thu & Kho xuất 100% khi import XML/Excel.
 */
export default function StationInvoiceSerialsPanel({
  companyId,
  userId,
  stations = [],
  salesInvoices = [],
  gdtInvoices = [],
  canEdit = false,
  onRelinked = null,
}) {
  const [serials, setSerials] = useState([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [relinking, setRelinking] = useState(false);
  const [banner, setBanner] = useState(null); // { type: 'ok' | 'err', text: string }

  const [form, setForm] = useState({
    station_id: '',
    template_code: '1',
    invoice_serial: '',
    channel_type: 'MIXED',
    note: '',
  });

  const notify = (text, type = 'ok') => {
    setBanner({ text, type });
    setTimeout(() => setBanner(null), 6000);
  };

  const loadSerials = useCallback(async () => {
    if (!companyId) return;
    setLoading(true);
    try {
      const res = await fetchStationInvoiceSerials({ companyId });
      if (res.error) notify(`Lỗi tải ký hiệu hóa đơn: ${res.error}`, 'err');
      else setSerials(res.data || []);
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  useEffect(() => {
    loadSerials();
  }, [loadSerials]);

  useEffect(() => {
    if (!form.station_id && stations.length > 0) {
      setForm((prev) => ({ ...prev, station_id: stations[0].id }));
    }
  }, [stations, form.station_id]);

  // Quét các ký hiệu hóa đơn bán ra đã phát sinh trong dữ liệu nhưng chưa khai báo trong bảng ánh xạ
  const unmappedDiscoveredSerials = useMemo(() => {
    const mappedSet = new Set(serials.map((s) => normalizeInvoiceSerial(s.invoice_serial)));
    const found = new Set();
    (Array.isArray(salesInvoices) ? salesInvoices : []).forEach((si) => {
      const ser = normalizeInvoiceSerial(si?.invoice_serial || si?.serial);
      if (ser && !mappedSet.has(ser)) found.add(ser);
    });
    (Array.isArray(gdtInvoices) ? gdtInvoices : []).forEach((g) => {
      if (String(g?.direction || '').toUpperCase() !== 'OUTBOUND') return;
      const ser = normalizeInvoiceSerial(g?.invoice_series || g?.invoice_serial);
      if (ser && !mappedSet.has(ser)) found.add(ser);
    });
    return Array.from(found).sort();
  }, [serials, salesInvoices, gdtInvoices]);

  const handleSave = async (e) => {
    e.preventDefault();
    if (!canEdit) return;
    setSaving(true);
    try {
      const res = await upsertStationInvoiceSerialRemote({
        companyId,
        stationId: form.station_id,
        templateCode: form.template_code,
        invoiceSerial: form.invoice_serial,
        channelType: form.channel_type,
        note: form.note,
        createdBy: userId,
      });
      if (res.error) {
        notify(res.error, 'err');
        return;
      }
      setForm((prev) => ({ ...prev, invoice_serial: '', note: '' }));
      await loadSerials();
      notify(`Đã lưu ký hiệu ${res.data?.invoice_serial} vào hệ thống (Supabase).`, 'ok');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (row) => {
    if (!canEdit || !row?.id) return;
    const res = await deleteStationInvoiceSerialRemote(row.id);
    if (res.error) {
      notify(res.error, 'err');
      return;
    }
    await loadSerials();
    notify(`Đã gỡ ký hiệu ${row.invoice_serial}.`, 'ok');
  };

  const handleRelinkAll = async () => {
    if (!canEdit) return;
    setRelinking(true);
    try {
      const res = await relinkSalesInvoicesBySerialsRemote();
      if (res.error) {
        notify(`Lỗi đồng bộ lại hóa đơn cũ: ${res.error}`, 'err');
        return;
      }
      const d = res.data || {};
      await onRelinked?.();
      notify(
        `Đã đồng bộ trạm theo ký hiệu: ${d.gdt_updated || 0} HĐ GDT, ${d.sales_invoices_updated || 0} HĐ bán ra, ${d.vouchers_updated || 0} chứng từ sổ cái.`,
        'ok'
      );
    } finally {
      setRelinking(false);
    }
  };

  const stationById = useMemo(() => {
    const m = new Map();
    (stations || []).forEach((s) => m.set(String(s.id), s));
    return m;
  }, [stations]);

  return (
    <div className="border border-slate-200 rounded-[var(--radius-md)] bg-white p-4.5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
        <div>
          <h4 className="text-sm font-bold text-slate-900">
            Ánh xạ Ký hiệu / Mẫu Hóa đơn Bán ra theo từng Cửa hàng
          </h4>
          <p className="text-xs text-slate-500 mt-0.5">
            Khai báo riêng các ký hiệu hóa đơn của từng cây xăng (VD: CH22 gồm 2 ký hiệu, CH18 gồm 3 ký hiệu). Khi import XML/Excel bán ra, hệ thống tự động tách doanh thu &amp; xuất kho 100% đúng trạm.
          </p>
        </div>
        {canEdit && serials.length > 0 && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon="ph-arrows-clockwise"
            disabled={relinking}
            onClick={handleRelinkAll}
          >
            {relinking ? 'Đang đồng bộ...' : 'Đồng bộ lại HĐ cũ'}
          </Button>
        )}
      </div>

      {banner && (
        <div
          className={`px-3 py-2 rounded-md text-xs font-medium border ${
            banner.type === 'err'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          {banner.text}
        </div>
      )}

      {unmappedDiscoveredSerials.length > 0 && canEdit && (
        <div className="px-3 py-2.5 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 flex flex-wrap items-center gap-2">
          <span className="font-semibold">Phát hiện ký hiệu đã có trong dữ liệu nhưng chưa gắn trạm:</span>
          {unmappedDiscoveredSerials.map((ser) => (
            <button
              key={ser}
              type="button"
              onClick={() => setForm((prev) => ({ ...prev, invoice_serial: ser }))}
              className="px-2 py-0.5 rounded bg-white border border-amber-300 font-mono font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
              title="Bấm để điền nhanh vào ô khai báo bên dưới"
            >
              + {ser}
            </button>
          ))}
        </div>
      )}

      {canEdit && (
        <form onSubmit={handleSave} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end text-xs">
          <div className="sm:col-span-3">
            <label className="block font-semibold text-slate-700 mb-1">Cửa hàng áp dụng *</label>
            <select
              value={form.station_id}
              onChange={(e) => setForm((p) => ({ ...p, station_id: e.target.value }))}
              className="w-full px-2.5 py-2 border border-slate-200 rounded-md bg-white font-medium"
              required
            >
              <option value="">-- Chọn trạm --</option>
              {(stations || []).map((st) => (
                <option key={st.id} value={st.id}>
                  {st.station_code || st.code} — {st.station_name || st.name}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="block font-semibold text-slate-700 mb-1">Ký hiệu HĐ *</label>
            <input
              type="text"
              required
              placeholder="VD: 1C26MHS"
              value={form.invoice_serial}
              onChange={(e) => setForm((p) => ({ ...p, invoice_serial: e.target.value.toUpperCase() }))}
              className="w-full px-2.5 py-2 border border-slate-200 rounded-md font-mono font-bold uppercase"
            />
          </div>
          <div className="sm:col-span-3">
            <label className="block font-semibold text-slate-700 mb-1">Loại hóa đơn / Kênh bán</label>
            <select
              value={form.channel_type}
              onChange={(e) => setForm((p) => ({ ...p, channel_type: e.target.value }))}
              className="w-full px-2.5 py-2 border border-slate-200 rounded-md bg-white"
            >
              {CHANNEL_TYPE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="block font-semibold text-slate-700 mb-1">Ghi chú</label>
            <input
              type="text"
              placeholder="VD: Mẫu trụ bơm"
              value={form.note}
              onChange={(e) => setForm((p) => ({ ...p, note: e.target.value }))}
              className="w-full px-2.5 py-2 border border-slate-200 rounded-md"
            />
          </div>
          <div className="sm:col-span-2">
            <Button type="submit" variant="primary" size="md" disabled={saving} className="w-full">
              {saving ? 'Đang lưu...' : '+ Thêm ký hiệu'}
            </Button>
          </div>
        </form>
      )}

      {/* Bảng danh sách ký hiệu đã khai báo theo trạm */}
      <div className="overflow-x-auto border border-slate-100 rounded-md">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-100">
              <th className="px-3 py-2">Ký hiệu HĐ</th>
              <th className="px-3 py-2">Cửa hàng gắn kết</th>
              <th className="px-3 py-2">Loại kênh</th>
              <th className="px-3 py-2">Ghi chú</th>
              {canEdit && <th className="px-3 py-2 text-right">Thao tác</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading && serials.length === 0 ? (
              <tr>
                <td colSpan={canEdit ? 5 : 4} className="px-3 py-5 text-center text-slate-400">
                  Đang tải bảng ánh xạ ký hiệu từ Supabase...
                </td>
              </tr>
            ) : serials.length === 0 ? (
              <tr>
                <td colSpan={canEdit ? 5 : 4} className="px-3 py-5 text-center text-slate-400">
                  Chưa khai báo ký hiệu hóa đơn nào. Hãy thêm 2 ký hiệu cho CH22 và 3 ký hiệu cho CH18 ở khung trên.
                </td>
              </tr>
            ) : (
              serials.map((row) => {
                const st = stationById.get(String(row.station_id));
                return (
                  <tr key={row.id} className="hover:bg-slate-50/70">
                    <td className="px-3 py-2 font-mono font-bold text-[var(--teal)]">
                      {row.invoice_serial}
                    </td>
                    <td className="px-3 py-2 font-semibold text-slate-800">
                      {st ? `${st.station_code || st.code} — ${st.station_name || st.name}` : row.station_id}
                    </td>
                    <td className="px-3 py-2">
                      <Badge tone="neutral" variant="soft">
                        {CHANNEL_LABEL_MAP[row.channel_type] || row.channel_type}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 text-slate-500">{row.note || '—'}</td>
                    {canEdit && (
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => handleDelete(row)}
                          className="text-rose-600 hover:underline font-semibold cursor-pointer"
                        >
                          Gỡ
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
