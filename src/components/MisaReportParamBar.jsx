import React, { useMemo } from 'react';
import SearchableSelect from './SearchableSelect';
import { getTodayVN, getLastDayOfMonth } from '../utils/vnDate';

export function computePresetDateRange(preset, year = 2026) {
  const y = Number(year) || 2026;
  const today = getTodayVN();
  if (preset === 'TODAY') return { from: today, to: today };
  if (preset === 'THIS_WEEK') {
    const dt = new Date(`${today}T00:00:00`);
    const day = dt.getDay();
    const diffToMon = day === 0 ? -6 : 1 - day;
    const mon = new Date(dt);
    mon.setDate(dt.getDate() + diffToMon);
    const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return { from: fmt(mon), to: today };
  }
  if (preset === 'THIS_MONTH') {
    const ym = today.slice(0, 7);
    return { from: `${ym}-01`, to: getLastDayOfMonth(ym) };
  }
  if (preset === 'YEAR') return { from: `${y}-01-01`, to: `${y}-12-31` };
  if (preset === 'H1') return { from: `${y}-01-01`, to: `${y}-06-30` };
  if (preset === 'H2') return { from: `${y}-07-01`, to: `${y}-12-31` };
  if (/^Q([1-4])$/.test(preset)) {
    const q = Number(preset.slice(1));
    const sm = String((q - 1) * 3 + 1).padStart(2, '0');
    const em = String(q * 3).padStart(2, '0');
    return { from: `${y}-${sm}-01`, to: getLastDayOfMonth(`${y}-${em}`) };
  }
  if (/^M(\d{2})$/.test(preset)) {
    const m = preset.slice(1);
    return { from: `${y}-${m}-01`, to: getLastDayOfMonth(`${y}-${m}`) };
  }
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}

/**
 * MisaReportParamBar — Thanh chọn Tham số Báo cáo & Sổ sách chuẩn MISA (dùng chung toàn app):
 *   - Kỳ báo cáo nhanh: Cả năm, Quý 1–4, 6 tháng, Tháng 01–12, Hôm nay, Tuần này, Tùy chọn
 *   - Từ ngày -> Đến ngày (bất kỳ khoảng ngày nào, VD: 11/11/2026 -> 27/12/2026)
 *   - Đơn vị / Trạm xăng (Toàn công ty, VP, CH22, CH18...)
 *   - Tài khoản (SearchableSelect)
 *   - Đối tượng KH/NCC/Cổ đông (SearchableSelect)
 *   - Tìm kiếm nhanh + Nút Đặt lại
 */
export default function MisaReportParamBar({
  title = 'Tham số báo cáo',
  dateFrom = '2026-01-01',
  dateTo = '2026-12-31',
  onDateChange,
  stationFilter = 'ALL',
  onStationChange,
  stations = [],
  accountFilter = '',
  onAccountChange,
  accounts = [],
  partnerFilter = '',
  onPartnerChange,
  partners = [],
  searchText = '',
  onSearchChange,
  onReset,
  extraRight = null,
  compact = false,
}) {
  const activeYear = Number(String(dateFrom || '2026').slice(0, 4)) || 2026;

  const activePreset = useMemo(() => {
    const presets = ['YEAR', 'Q1', 'Q2', 'Q3', 'Q4', 'H1', 'H2', 'TODAY', 'THIS_MONTH'];
    for (const p of presets) {
      const r = computePresetDateRange(p, activeYear);
      if (r.from === dateFrom && r.to === dateTo) return p;
    }
    for (let m = 1; m <= 12; m += 1) {
      const key = `M${String(m).padStart(2, '0')}`;
      const r = computePresetDateRange(key, activeYear);
      if (r.from === dateFrom && r.to === dateTo) return key;
    }
    return 'CUSTOM';
  }, [dateFrom, dateTo, activeYear]);

  const applyPreset = (preset, yr = activeYear) => {
    if (preset === 'CUSTOM') return;
    const r = computePresetDateRange(preset, yr);
    onDateChange?.(r.from, r.to);
  };

  const accountOptions = useMemo(
    () =>
      (Array.isArray(accounts) ? accounts : []).map((a) => ({
        value: String(a.code || a.value || ''),
        label: a.label || `${a.code} — ${a.name || ''}`,
      })),
    [accounts]
  );

  const partnerOptions = useMemo(
    () =>
      (Array.isArray(partners) ? partners : [])
        .filter((p) => p && (p.id || p.partner_code))
        .map((p) => ({
          value: String(p.id || p.partner_code),
          label: `${p.partner_name || p.name}${p.tax_code ? ` (${p.tax_code})` : ''}`,
          sublabel: p.tax_code || p.partner_code || '',
          keywords: `${p.partner_name || p.name} ${p.short_name || ''} ${p.tax_code || ''} ${p.partner_code || ''}`,
        })),
    [partners]
  );

  return (
    <div className={`bg-white border border-slate-200/80 rounded-2xl shadow-[0_2px_10px_-4px_rgba(15,23,42,0.05)] ${compact ? 'p-3' : 'p-4'} space-y-3 print:hidden`}>
      {/* Hàng 1: Kỳ nhanh + Năm + Extra actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mr-1 inline-flex items-center gap-1">
            <i className="ph ph-sliders-horizontal text-teal-700 text-sm" />
            {title}:
          </span>
          <select
            value={activeYear}
            onChange={(e) => {
              const nextY = Number(e.target.value);
              applyPreset(activePreset === 'CUSTOM' ? 'YEAR' : activePreset, nextY);
            }}
            className="px-2 py-1 text-xs font-bold rounded-lg border border-slate-200 bg-slate-50 text-slate-800 outline-none focus:border-teal-500"
          >
            {[2025, 2026, 2027, 2028].map((y) => (
              <option key={y} value={y}>
                Năm {y}
              </option>
            ))}
          </select>

          {[
            { id: 'YEAR', label: 'Cả năm' },
            { id: 'Q1', label: 'Quý 1' },
            { id: 'Q2', label: 'Quý 2' },
            { id: 'Q3', label: 'Quý 3' },
            { id: 'Q4', label: 'Quý 4' },
          ].map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p.id)}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                activePreset === p.id
                  ? 'bg-teal-700 text-white border-teal-700'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {p.label}
            </button>
          ))}

          <select
            value={activePreset.startsWith('M') ? activePreset : ''}
            onChange={(e) => {
              if (e.target.value) applyPreset(e.target.value);
            }}
            className={`px-2 py-1 text-xs font-semibold rounded-lg border outline-none cursor-pointer ${
              activePreset.startsWith('M')
                ? 'bg-teal-700 text-white border-teal-700'
                : 'bg-white text-slate-700 border-slate-200'
            }`}
          >
            <option value="" className="bg-white text-slate-700">
              Chọn tháng...
            </option>
            {Array.from({ length: 12 }, (_, idx) => {
              const m = String(idx + 1).padStart(2, '0');
              return (
                <option key={m} value={`M${m}`} className="bg-white text-slate-700">
                  Tháng {m}/{activeYear}
                </option>
              );
            })}
          </select>

          <button
            type="button"
            onClick={() => applyPreset('TODAY')}
            className={`px-2 py-1 rounded-lg text-xs font-semibold border cursor-pointer ${
              activePreset === 'TODAY'
                ? 'bg-teal-700 text-white border-teal-700'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
            }`}
          >
            Hôm nay
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onReset && (
            <button
              type="button"
              onClick={onReset}
              className="px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 border border-slate-200 inline-flex items-center gap-1 cursor-pointer"
            >
              <i className="ph ph-arrow-counter-clockwise text-xs" />
              Đặt lại
            </button>
          )}
          {extraRight}
        </div>
      </div>

      {/* Hàng 2: Từ ngày -> Đến ngày + Đơn vị/Trạm + Tài khoản + Đối tượng + Từ khóa */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 pt-2 border-t border-slate-100 text-xs">
        <div className="lg:col-span-2">
          <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Từ ngày</label>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => onDateChange?.(e.target.value, dateTo)}
            className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono text-xs bg-white outline-none focus:border-teal-500"
          />
        </div>

        <div className="lg:col-span-2">
          <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Đến ngày</label>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => onDateChange?.(dateFrom, e.target.value)}
            className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono text-xs bg-white outline-none focus:border-teal-500"
          />
        </div>

        {onStationChange && (
          <div className="lg:col-span-2">
            <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Đơn vị / Trạm</label>
            <select
              value={stationFilter}
              onChange={(e) => onStationChange(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white outline-none focus:border-teal-500"
            >
              <option value="ALL">Toàn công ty</option>
              <option value="VP">Văn phòng (VP)</option>
              {(Array.isArray(stations) ? stations : []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.station_code || s.code} — {s.station_name || s.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {onAccountChange && (
          <div className="lg:col-span-2">
            <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Tài khoản</label>
            <SearchableSelect
              size="xs"
              allowEmpty
              value={accountFilter}
              placeholder="Tất cả TK"
              emptyLabel="-- Tất cả tài khoản --"
              searchPlaceholder="Gõ mã TK (1121, 131, 331)..."
              dropdownMinWidth={260}
              options={accountOptions}
              onChange={(val) => onAccountChange(val)}
            />
          </div>
        )}

        {onPartnerChange && (
          <div className="lg:col-span-2">
            <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Đối tượng</label>
            <SearchableSelect
              size="xs"
              allowEmpty
              value={partnerFilter}
              placeholder="Tất cả đối tượng"
              emptyLabel="-- Tất cả đối tượng --"
              searchPlaceholder="Gõ tên NCC, KH, Cổ đông..."
              dropdownMinWidth={300}
              options={partnerOptions}
              onChange={(val) => onPartnerChange(val)}
            />
          </div>
        )}

        {onSearchChange && (
          <div className="lg:col-span-2">
            <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Tìm kiếm</label>
            <input
              type="text"
              value={searchText}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Số CT, diễn giải..."
              className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white outline-none focus:border-teal-500"
            />
          </div>
        )}
      </div>
    </div>
  );
}
