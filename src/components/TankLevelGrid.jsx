import React, { useMemo, useState } from 'react';

const FUEL_LABELS = {
  RON95_III: 'Xăng E10 RON 95-III',
  RON95_V: 'Xăng E10 RON 95-V',
  E5_RON92: 'Xăng E5 RON 92',
  DO_005S: 'Dầu DO 0,05S-II',
  DO_0001S: 'Dầu DO 0,001S-V',
};

/**
 * TankLevelGrid — Mức tồn theo bồn chứa trực quan theo phong cách Industrial Minimalism.
 * - Tuyệt đối giữ chặt phân quyền RBAC:
 *   + SALES: Ẩn toàn bộ thông tin tồn bồn nội bộ.
 *   + STATION_MGR: Chỉ thấy các bồn của đúng trạm phụ trách.
 *   + DIRECTOR / ACCOUNTANT: Thấy toàn bộ bồn và có bộ lọc nhanh theo từng trạm.
 */
export default function TankLevelGrid({
  tanks = [],
  roleCode = 'GUEST',
  assignedStationCode = '',
  assignedStationId = null,
  onOpenTanks,
  onSendUrgentAlert,
}) {
  const [selectedStation, setSelectedStation] = useState('ALL');
  const isManager = roleCode === 'STATION_MGR';
  const resolvedMgrStationCode =
    assignedStationCode || (assignedStationId ? `HSP-CH0${assignedStationId}` : 'HSP-CH01');

  const roleFilteredTanks = useMemo(() => {
    const list = Array.isArray(tanks) ? tanks : [];
    if (isManager) {
      return list.filter(
        (t) =>
          t.station_code === resolvedMgrStationCode ||
          (assignedStationId && String(t.station_code || '').endsWith(`0${assignedStationId}`))
      );
    }
    return list;
  }, [tanks, isManager, resolvedMgrStationCode, assignedStationId]);

  const stationOptions = useMemo(() => {
    if (isManager) return [];
    const set = new Set();
    roleFilteredTanks.forEach((t) => {
      if (t.station_code) set.add(t.station_code);
    });
    return Array.from(set);
  }, [roleFilteredTanks, isManager]);

  const displayedTanks = useMemo(() => {
    if (isManager || selectedStation === 'ALL') return roleFilteredTanks;
    return roleFilteredTanks.filter((t) => t.station_code === selectedStation);
  }, [roleFilteredTanks, isManager, selectedStation]);

  // RBAC: Ẩn khối tồn bồn đối với SALES (đặt sau toàn bộ hook)
  if (roleCode === 'SALES') {
    return null;
  }

  const lowCount = displayedTanks.filter((t) => Number(t.current_percent || 0) < 25).length;

  return (
    <section className="bg-[var(--panel)] border border-[var(--line)] rounded-lg p-4 space-y-3.5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-2.5 border-b border-[var(--line)]">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h2 className="text-sm font-bold text-[var(--ink)] tracking-tight">
            Mức tồn theo bồn chứa
          </h2>
          {lowCount > 0 ? (
            <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-[var(--flamesoft)] text-[var(--flame)] tabular-nums">
              {lowCount} bồn dưới 25%
            </span>
          ) : (
            <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-[var(--oksoft)] text-[var(--ok)]">
              Đủ dự trữ
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {!isManager && stationOptions.length > 1 && (
            <div className="inline-flex items-center bg-[#EEF2F1] p-0.5 rounded-md border border-[var(--line)]">
              <button
                type="button"
                onClick={() => setSelectedStation('ALL')}
                className={`px-2.5 py-1 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
                  selectedStation === 'ALL'
                    ? 'bg-[var(--panel)] text-[var(--ink)]'
                    : 'text-[var(--mute)] hover:text-[var(--ink)]'
                }`}
              >
                Tất cả ({roleFilteredTanks.length})
              </button>
              {stationOptions.map((stCode) => (
                <button
                  key={stCode}
                  type="button"
                  onClick={() => setSelectedStation(stCode)}
                  className={`px-2.5 py-1 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
                    selectedStation === stCode
                      ? 'bg-[var(--panel)] text-[var(--teal)]'
                      : 'text-[var(--mute)] hover:text-[var(--ink)]'
                  }`}
                >
                  {stCode}
                </button>
              ))}
            </div>
          )}

          {onOpenTanks && (
            <button
              type="button"
              onClick={onOpenTanks}
              className="px-2.5 py-1 rounded-md border border-[var(--line)] bg-[var(--panel)] hover:bg-[#EEF2F1] text-[var(--teal)] text-xs font-semibold transition-colors cursor-pointer"
            >
              Đo bồn →
            </button>
          )}
        </div>
      </div>

      {displayedTanks.length === 0 ? (
        <div className="py-8 text-center text-xs text-[var(--mute)]">
          Chưa có dữ liệu barem bồn chứa cho phạm vi trạm hiện tại.
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {displayedTanks.map((tank) => {
            const pct = Number(tank.current_percent || 0);
            const clampedPct = Math.max(0, Math.min(100, pct));
            const isCritical = pct < 25 || tank.is_low_stock;
            const actualStock = Math.round(Number(tank.actual_stock || 0));
            const maxCap = Math.round(Number(tank.max_capacity || 25000));
            const fuelTitle = FUEL_LABELS[tank.fuel_type] || tank.fuel_type || 'Nhiên liệu';
            const shortTankName = (tank.tank_name || '').split(':')[0] || tank.tank_name || 'Bồn';

            return (
              <div
                key={tank.baremId || `${tank.station_code}_${tank.tank_name}`}
                className="border border-[var(--line)] rounded-lg p-3 bg-[var(--panel)] flex flex-col justify-between gap-2.5"
              >
                {/* Đầu thẻ: Mã trạm & Trạng thái */}
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-bold px-1.5 py-0.5 rounded bg-[#EEF2F1] text-[var(--ink)] truncate">
                    {tank.station_code}
                  </span>
                  <span
                    className={`text-[11px] font-semibold px-1.5 py-0.5 rounded tabular-nums ${
                      isCritical
                        ? 'bg-[var(--flamesoft)] text-[var(--flame)]'
                        : 'bg-[var(--oksoft)] text-[var(--ok)]'
                    }`}
                  >
                    {isCritical ? 'Cận đáy' : 'Ổn định'}
                  </span>
                </div>

                {/* Bình trụ mức nhiên liệu */}
                <div className="flex justify-center py-0.5">
                  <div
                    className="w-20 h-24 rounded-lg border-2 border-[var(--ink)] bg-[#F7F9F8] relative overflow-hidden flex items-center justify-center"
                    aria-label={`${shortTankName}: ${pct}%`}
                  >
                    {/* Mực nhiên liệu dâng từ đáy */}
                    <div
                      className="absolute inset-x-0 bottom-0 transition-all duration-300"
                      style={{
                        height: `${clampedPct}%`,
                        backgroundColor: isCritical ? 'var(--flame)' : 'var(--fuel)',
                      }}
                    />
                    {/* Vạch chia công nghiệp */}
                    <div className="absolute inset-x-0 top-1/4 border-t border-dashed border-[var(--ink)]/20 pointer-events-none" />
                    <div className="absolute inset-x-0 top-1/2 border-t border-dashed border-[var(--ink)]/20 pointer-events-none" />
                    <div className="absolute inset-x-0 top-3/4 border-t border-dashed border-[var(--ink)]/20 pointer-events-none" />

                    {/* Giá trị % ở chính giữa */}
                    <span className="relative z-10 px-1.5 py-0.5 rounded bg-[var(--panel)]/95 border border-[var(--line)] text-xs font-bold tabular-nums text-[var(--ink)]">
                      {pct}%
                    </span>
                  </div>
                </div>

                {/* Tên bồn & Định lượng Lít */}
                <div className="text-center space-y-0.5">
                  <p className="text-xs font-bold text-[var(--ink)] truncate" title={tank.tank_name}>
                    {shortTankName}
                  </p>
                  <p className="text-[11px] text-[var(--mute)] truncate">{fuelTitle}</p>
                  <p className="text-[11px] font-semibold tabular-nums text-[var(--ink)] pt-0.5">
                    {actualStock.toLocaleString('vi-VN')} / {maxCap.toLocaleString('vi-VN')} L
                  </p>
                </div>

                {isCritical && onSendUrgentAlert && (
                  <button
                    type="button"
                    onClick={() => onSendUrgentAlert(tank)}
                    className="w-full py-1.5 rounded-md bg-[var(--flamesoft)] hover:bg-[#FBD5C3] text-[var(--flame)] text-[11px] font-semibold transition-colors cursor-pointer"
                  >
                    Báo đặt hàng ({tank.days_remaining} ngày)
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
