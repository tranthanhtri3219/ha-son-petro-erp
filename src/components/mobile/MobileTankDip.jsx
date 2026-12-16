import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useData, lookupTankBaremLiters } from '../../contexts/DataContext';
import { STANDARD_FUELS } from '../../utils/fuelMatcher';
import { getTodayVN, formatDateTimeVN } from '../../utils/vnDate';
import { getAllowedStations } from '../../utils/appSafetyGuards';
import { sameStationId } from '../../services/stationInfrastructureService';

const FUEL_LABELS = {
  RON95_III: 'Xăng E10 RON 95-III',
  RON95_V: 'Xăng E10 RON 95-V',
  E5_RON92: 'Xăng E5 RON 92',
  DO_005S: 'Dầu DO 0,05S-II',
  DO_0001S: 'Dầu DO 0,001S-V (Mức 5)',
  'DO-0001S': 'Dầu DO 0,001S-V (Mức 5)',
};

export default function MobileTankDip({ stationIdFilter }) {
  const { userProfile } = useAuth();
  const {
    stations = [],
    tankBaremTables = [],
    getTankBookBalance,
    createTankLog,
    compressFieldImage,
  } = useData();

  // Chọn trạm (Fail-closed cho STATION_MGR / SALES nếu chưa gán trạm hợp lệ)
  const allowedStations = useMemo(() => getAllowedStations(userProfile, stations), [userProfile, stations]);
  const [stationId, setStationId] = useState(() => {
    const firstAllowed = getAllowedStations(userProfile, stations)[0];
    if (firstAllowed) return firstAllowed.id;
    if (stationIdFilter) return stationIdFilter;
    return '';
  });

  useEffect(() => {
    if (!stationId && allowedStations.length > 0) {
      setStationId(allowedStations[0].id);
    }
  }, [stationId, allowedStations]);

  const [dipInputs, setDipInputs] = useState({});
  // Giữ đối tượng File nén tạm trong RAM (upload erp-attachments/tank-dips/ lúc bấm Lưu) + preview tạm có revokeObjectURL
  const [pendingDipFiles, setPendingDipFiles] = useState({});
  const [dipPhotoPreviews, setDipPhotoPreviews] = useState({});
  const dipPhotoPreviewsRef = useRef({});
  dipPhotoPreviewsRef.current = dipPhotoPreviews;
  const [savedBanner, setSavedBanner] = useState('');
  const [errorBanner, setErrorBanner] = useState('');
  const [savingTankId, setSavingTankId] = useState(null);

  useEffect(() => {
    return () => {
      Object.values(dipPhotoPreviewsRef.current || {}).forEach((url) => {
        if (url) URL.revokeObjectURL(url);
      });
    };
  }, []);

  const formatNum = (num, digits = 0) =>
    Number(num || 0).toLocaleString('vi-VN', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });

  // Lọc danh sách bồn theo trạm (UUID-safe, không hardcode HSP-CH01..04)
  const stationTanks = useMemo(() => {
    const selectedStation = allowedStations.find((s) => sameStationId(s.id, stationId));
    return tankBaremTables.filter((t) => {
      if (stationId === 'ALL') return true;
      if (!stationId) return false;
      return (
        sameStationId(t.station_id, stationId) ||
        (selectedStation?.station_code && t.station_code === selectedStation.station_code)
      );
    });
  }, [tankBaremTables, stationId, allowedStations]);

  // Chụp ảnh thước đo (nén trong RAM, KHÔNG gán blob: vào payload DB)
  const handlePhotoCapture = async (tankId, file) => {
    if (!file) return;
    try {
      let preparedFile = file;
      if (typeof compressFieldImage === 'function' && file.type?.startsWith('image/')) {
        const comp = await compressFieldImage(file, 1000, 0.7);
        if (comp && comp.size > 0) {
          preparedFile = new File([comp], file.name.replace(/\.[^.]+$/, '.webp'), {
            type: comp.type || 'image/webp',
          });
        }
      }
      const previewUrl = URL.createObjectURL(preparedFile);
      setPendingDipFiles((prev) => ({ ...prev, [tankId]: preparedFile }));
      setDipPhotoPreviews((prev) => {
        if (prev[tankId]) URL.revokeObjectURL(prev[tankId]);
        return { ...prev, [tankId]: previewUrl };
      });
    } catch (e) {
      console.warn('Lỗi nén ảnh thước đo:', e);
    }
  };

  // Lưu kết quả đo bồn (truyền File thật sang createTankLog -> record_tank_loss_rpc)
  const handleSaveDip = async (tank, dipVal, baremLiters, bookBalance, diffLiters) => {
    if (dipVal === '' || dipVal === null || dipVal === undefined || Number(dipVal) < 0) return;
    setSavingTankId(tank.id);
    const selectedStation = allowedStations.find((s) => sameStationId(s.id, stationId));
    const photoFile = pendingDipFiles[tank.id] || null;
    try {
      const res = await createTankLog(
        {
          tank_id: tank.id,
          tank_name: tank.tank_name,
          station_id: tank.station_id || stationId || '',
          station_code: tank.station_code || selectedStation?.station_code || '',
          fuel_type: tank.fuel_type,
          dip_unit: tank.dip_unit || 'MM',
          dip_value: Number(dipVal),
          opening_liters: bookBalance,
          imported_liters: 0,
          egas_sold_liters: 0,
          actual_closing_liters: baremLiters,
          discrepancy_liters: diffLiters,
          allowed_loss_percent: Number(tank.allowed_loss_percent ?? 0.15),
          measured_by: userProfile?.full_name || 'Cửa hàng trưởng',
          log_date: getTodayVN(),
          note: `Đo thước mobile lúc ${formatDateTimeVN(new Date())}`,
        },
        photoFile
      );

      if (res?.error || res?.blocked) {
        setErrorBanner(String(res.message || 'Không thể lưu biên bản đo bồn.'));
        return;
      }

      setPendingDipFiles((prev) => {
        const next = { ...prev };
        delete next[tank.id];
        return next;
      });
      setDipPhotoPreviews((prev) => {
        if (prev[tank.id]) URL.revokeObjectURL(prev[tank.id]);
        const next = { ...prev };
        delete next[tank.id];
        return next;
      });

      setSavedBanner(`✓ Đã lưu đo bồn ${tank.tank_name}: ${formatNum(baremLiters)} Lít (Lệch: ${diffLiters > 0 ? '+' : ''}${formatNum(diffLiters)} L)`);
      setErrorBanner('');
      setTimeout(() => setSavedBanner(''), 5000);
    } catch (err) {
      setErrorBanner(err?.message || 'Có lỗi khi lưu kết quả đo bồn.');
    } finally {
      setSavingTankId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header chọn trạm */}
      <div className="bg-[var(--surface)] rounded-lg border border-[var(--line)] p-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-[var(--teal-soft)] flex items-center justify-center text-[var(--teal)]">
            <i className="ph ph-drop-half-bottom text-lg"></i>
          </div>
          <div>
            <h3 className="text-xs font-bold text-[var(--ink)]">
              Đo Thước Bồn Hiện Trường
            </h3>
            <span className="text-[11px] text-[var(--ink-muted)]">
              Nội suy Barem tự động theo chuẩn TT43
            </span>
          </div>
        </div>

        <div>
          <select
            value={stationId}
            disabled={allowedStations.length <= 1 && ['STATION_MGR', 'SALES'].includes(String(userProfile?.role_code || '').toUpperCase())}
            onChange={(e) => setStationId(e.target.value || '')}
            className="min-h-[38px] px-2.5 py-1 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold text-slate-800 focus:bg-white cursor-pointer"
          >
            {allowedStations.length === 0 ? (
              <option value="">Chưa được phân quyền trạm</option>
            ) : (
              allowedStations.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.station_code}
                </option>
              ))
            )}
          </select>
        </div>
      </div>

      {allowedStations.length === 0 && (
        <div className="p-3.5 bg-rose-50 border border-rose-200 text-rose-900 rounded-[var(--radius-lg)] text-xs font-bold">
          Tài khoản chưa được phân quyền trạm phụ trách (Fail-closed). Vui lòng liên hệ Giám đốc hoặc Kế toán trưởng để gán trạm hợp lệ.
        </div>
      )}

      {errorBanner && (
        <div className="p-3 bg-rose-50 border border-[var(--flame)] text-[var(--flame)] rounded-lg text-xs font-semibold flex items-center justify-between gap-2">
          <span>{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner('')}
            className="text-xs font-semibold hover:underline"
          >
            Đóng
          </button>
        </div>
      )}

      {/* Thông báo đã lưu */}
      {savedBanner && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-[var(--radius-lg)] text-xs font-bold flex items-center justify-between animate-fadeIn">
          <div className="flex items-center gap-2">
            <i className="ph ph-check-circle text-emerald-600 text-lg shrink-0"></i>
            <span>{savedBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setSavedBanner('')}
            className="text-emerald-700 hover:text-emerald-900"
          >
            ✕
          </button>
        </div>
      )}

      {/* Danh sách bồn (Vertical Card Stack) */}
      <div className="space-y-3">
        {stationTanks.map((tank) => {
          const dipVal = Number(dipInputs[tank.id] || 0);

          // Nội suy Barem tức thì
          const baremLiters =
            dipVal > 0 && Array.isArray(tank.points) && tank.points.length > 0
              ? lookupTankBaremLiters(tank.points, dipVal)
              : dipVal > 0
              ? Math.round(dipVal * (tank.dip_unit === 'MM' ? 11.3 : 113))
              : 0;

          // Tồn sổ sách hiện tại (lấy chuẩn từ tanks.current_book_liters, bảo toàn số âm)
          const bookData = getTankBookBalance ? getTankBookBalance(tank.id) : null;
          const bookBalance =
            bookData && bookData.bookBalance !== undefined && bookData.bookBalance !== null
              ? Number(bookData.bookBalance)
              : Number(tank.current_book_liters ?? tank.current_stock ?? 0);

          const capacity = tank.max_capacity || 25000;
          const pct = Math.min(100, Math.round((baremLiters / capacity) * 100));

          // Chênh lệch thực tế vs sổ sách
          const diffLiters = baremLiters > 0 ? baremLiters - bookBalance : 0;
          const lossRate = bookBalance > 0 ? (diffLiters / bookBalance) * 100 : 0;
          const absLossRate = Math.abs(lossRate);

          // Badge trạng thái theo chuẩn TT43
          let statusBadge = {
            label: 'Chưa đo',
            color: 'bg-slate-100 text-slate-600 border-slate-200',
          };

          if (baremLiters > 0) {
            if (diffLiters > 0) {
              statusBadge = {
                label: `Thừa kiểm kê (+${Math.round(diffLiters)} L)`,
                color: 'bg-[var(--teal-soft)] text-[var(--teal)] border-[var(--teal)]/30',
              };
            } else if (absLossRate <= 0.15) {
              statusBadge = {
                label: 'An toàn (≤0.15%)',
                color: 'bg-emerald-50 text-emerald-800 border-emerald-200',
              };
            } else if (absLossRate <= 0.35) {
              statusBadge = {
                label: 'Cảnh báo nội bộ',
                color: 'bg-amber-50 text-amber-800 border-amber-300',
              };
            } else {
              statusBadge = {
                label: 'Vượt trần TT43 (>0.35%)',
                color: 'bg-rose-50 text-rose-800 border-rose-300',
              };
            }
          }

          const fuelBadgeColor =
            STANDARD_FUELS[tank.fuel_type]?.badge_color || 'bg-teal-50 text-teal-800 border-teal-200';

          return (
            <div
              key={tank.id}
              className="bg-white rounded-[var(--radius-lg)] border border-slate-200/90 p-4 space-y-3"
            >
              {/* Header bồn */}
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-slate-100 text-slate-700 font-mono">
                      {tank.station_code || allowedStations.find((s) => sameStationId(s.id, stationId))?.station_code || ''}
                    </span>
                    <span className={`px-2 py-0.5 rounded text-[11px] font-bold border ${fuelBadgeColor}`}>
                      {FUEL_LABELS[tank.fuel_type] || tank.fuel_type}
                    </span>
                  </div>
                  <h4 className="text-sm font-bold text-slate-900 mt-1">
                    {tank.tank_name}
                  </h4>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Dung tích: <b>{formatNum(capacity)} L</b> • Đơn vị thước: <b className="text-teal-700">{tank.dip_unit || 'MM'}</b>
                  </div>
                </div>

                {/* Tồn sổ sách */}
                <div className="text-right">
                  <span className="text-[11px] font-bold text-slate-400  block">
                    Tồn sổ sách
                  </span>
                  <b className={`text-xs font-black tabular-nums ${bookBalance < 0 ? 'text-rose-600' : 'text-slate-800'}`}>
                    {formatNum(bookBalance)} L
                  </b>
                </div>
              </div>

              {/* Ô nhập số đo thước cỡ lớn (min-h-[52px], text-xl) */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Chiều cao thước đo ({tank.dip_unit || 'MM'}) *
                </label>
                <div className="relative">
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    placeholder={`Nhập số đo ${tank.dip_unit || 'MM'}...`}
                    value={dipInputs[tank.id] || ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDipInputs((prev) => ({ ...prev, [tank.id]: val }));
                    }}
                    className="w-full min-h-[52px] px-3.5 py-2 bg-slate-50 border-2 border-slate-300 focus:border-teal-600 rounded-[var(--radius-md)] text-xl font-black text-slate-900 text-center pr-14 focus:outline-none focus:bg-white tabular-nums"
                  />
                  <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-black text-slate-400">
                    {tank.dip_unit || 'MM'}
                  </span>
                </div>
              </div>

              {/* Kết quả nội suy Barem & Chênh lệch */}
              <div className="p-3 bg-slate-50/80 rounded-[var(--radius-md)] border border-slate-200/70 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-500">Thực tế Barem:</span>
                  <b className="text-teal-900 font-extrabold text-base tabular-nums">
                    {baremLiters > 0 ? `${formatNum(baremLiters)} Lít` : '—'}
                  </b>
                </div>

                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-500">Chênh lệch:</span>
                  <div className="flex items-center gap-1.5">
                    <b
                      className={`font-extrabold tabular-nums text-sm ${
                        diffLiters === 0
                          ? 'text-slate-700'
                          : diffLiters > 0
                          ? 'text-emerald-700'
                          : 'text-rose-700'
                      }`}
                    >
                      {baremLiters > 0
                        ? `${diffLiters > 0 ? '+' : ''}${formatNum(diffLiters)} L (${diffLiters > 0 ? '+' : ''}${formatNum(lossRate, 2)}%)`
                        : '—'}
                    </b>
                    {baremLiters > 0 && (
                      <span className={`px-2 py-0.5 rounded text-[11px] font-bold border ${statusBadge.color}`}>
                        {statusBadge.label}
                      </span>
                    )}
                  </div>
                </div>

                {/* Thanh phần trăm bồn */}
                <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden mt-1">
                  <div
                    className={`h-full transition-all ${
                      pct < 25 ? 'bg-rose-500' : pct < 40 ? 'bg-amber-500' : 'bg-teal-500'
                    }`}
                    style={{ width: `${pct}%` }}
                  ></div>
                </div>
              </div>

              {/* Nút chụp ảnh thước đo & Nút lưu */}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <label className="min-h-[44px] px-3 py-2 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-[var(--radius-md)] text-xs font-bold text-slate-700 flex items-center justify-center gap-1.5 cursor-pointer transition-colors">
                  <i className="ph ph-camera text-teal-600 text-sm"></i>
                  <span>{pendingDipFiles[tank.id] ? 'Đã chụp ✓' : 'Chụp ảnh thước'}</span>
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                    onChange={(e) => handlePhotoCapture(tank.id, e.target.files?.[0])}
                  />
                </label>

                <button
                  type="button"
                  disabled={dipInputs[tank.id] === undefined || dipInputs[tank.id] === '' || savingTankId === tank.id}
                  onClick={() => handleSaveDip(tank, dipInputs[tank.id], baremLiters, bookBalance, diffLiters)}
                  className={`min-h-[44px] px-3 py-2 rounded-[var(--radius-md)] text-xs font-bold text-white flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    dipInputs[tank.id] !== undefined && dipInputs[tank.id] !== ''
                      ? 'bg-teal-600 hover:bg-teal-700'
                      : 'bg-slate-300 cursor-not-allowed'
                  }`}
                >
                  {savingTankId === tank.id ? (
                    <>
                      <i className="ph ph-spinner animate-spin text-sm"></i>
                      <span>Đang lưu...</span>
                    </>
                  ) : (
                    <>
                      <i className="ph ph-check text-sm"></i>
                      <span>Lưu kết quả đo bồn</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
