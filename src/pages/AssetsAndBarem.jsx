import React, { useState, useMemo, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData, lookupTankBaremLiters } from '../contexts/DataContext';
import CurrencyInput from '../components/CurrencyInput';
import TankFormModal from '../components/infrastructure/TankFormModal';
import { sameStationId } from '../services/stationInfrastructureService';
import { checkEntityUsage } from '../utils/deleteGuard';
import ExcelImportExportBar from '../components/ExcelImportExportBar';

export default function AssetsAndBarem() {
  const { userProfile } = useAuth();
  const {
    stations = [],
    fixedAssets,
    ccdcTools,
    tankBaremTables = [],
    fuelCategories = [],
    pumpNozzles = [],
    tankLogs = [],
    shiftLogs = [],
    itemsCatalog = [],
    addFixedAsset,
    transferAssetStation,
    addCcdcTool,
    runMonthlyDepreciationAndAllocation,
    saveTank,
    toggleTankActive,
    saveBaremPoint,
    deleteBaremPoint,
  } = useData();

  const ccdcCatalogItems = useMemo(() => {
    return (itemsCatalog || []).filter((i) => i.item_type === 'CCDC' && i.is_active !== false);
  }, [itemsCatalog]);

  const [activeSubTab, setActiveSubTab] = useState('BAREM');
  const [depreciationMonth, setDepreciationMonth] = useState('2026-11');
  const [statusBanner, setStatusBanner] = useState('');
  const [showTankModal, setShowTankModal] = useState(false);
  const [editingTank, setEditingTank] = useState(null);

  // State công cụ tra cứu Barem nhanh (không hardcode barem-ch01-b3)
  const [selectedTankId, setSelectedTankId] = useState(() => tankBaremTables[0]?.id || '');
  const [testDipInput, setTestDipInput] = useState(0);
  const [newPointDip, setNewPointDip] = useState('');
  const [newPointLiters, setNewPointLiters] = useState('');

  useEffect(() => {
    if (!selectedTankId && tankBaremTables.length > 0) {
      setSelectedTankId(tankBaremTables[0].id);
    }
  }, [selectedTankId, tankBaremTables]);

  // Form Ghi tăng TSCĐ (TK 211)
  const [assetForm, setAssetForm] = useState({
    asset_name: '',
    station_code: 'HSP-CH01',
    put_in_use_date: '2026-11-15',
    original_cost: 65000000,
    useful_months: 60,
    expense_account: '641',
  });

  // Form Ghi tăng CCDC (TK 242)
  const [toolForm, setToolForm] = useState({
    tool_name: '',
    station_code: 'HSP-CH01',
    issue_date: '2026-11-15',
    total_value: 9000000,
    total_months: 12,
    expense_account: '641',
  });

  const canManageAssets =
    userProfile.role_code === 'DIRECTOR' || userProfile.role_code === 'ACCOUNTANT';

  const formatVND = (num) =>
    new Intl.NumberFormat('vi-VN').format(Math.round(Number(num || 0)));

  const activeBaremTank = useMemo(
    () =>
      tankBaremTables.find((t) => sameStationId(t.id, selectedTankId)) || tankBaremTables[0] || null,
    [tankBaremTables, selectedTankId]
  );

  // Quy đổi chiều cao tra cứu sang chuẩn MM trước khi nội suy Barem
  const testDipMm = useMemo(() => {
    const raw = Number(testDipInput ?? 0);
    if (!Number.isFinite(raw) || raw < 0) return 0;
    return String(activeBaremTank?.dip_unit || 'MM').toUpperCase() === 'CM' ? raw * 10 : raw;
  }, [testDipInput, activeBaremTank?.dip_unit]);

  const interpolatedLiters = useMemo(() => {
    if (!activeBaremTank || !Array.isArray(activeBaremTank.points) || activeBaremTank.points.length === 0) return 0;
    return lookupTankBaremLiters(activeBaremTank.points, testDipMm);
  }, [activeBaremTank, testDipMm]);

  const handleRunDepreciation = async () => {
    const res = await runMonthlyDepreciationAndAllocation(depreciationMonth);
    setStatusBanner(
      `✓ Đã hạch toán Khấu hao TSCĐ (${formatVND(res.totalDep)}đ) và Phân bổ CCDC (${formatVND(
        res.totalAlloc
      )}đ) tháng ${depreciationMonth} vào Sổ Nhật Ký Chung (TK 641, 2141, 242)!`
    );
    setTimeout(() => setStatusBanner(''), 6000);
  };

  const handleCreateAsset = async (e) => {
    e.preventDefault();
    await addFixedAsset(assetForm);
    setAssetForm((prev) => ({ ...prev, asset_name: '', original_cost: 50000000 }));
  };

  const handleCreateTool = async (e) => {
    e.preventDefault();
    await addCcdcTool(toolForm);
    setToolForm((prev) => ({ ...prev, tool_name: '', total_value: 6000000 }));
  };

  const handleAddBaremPoint = async (e) => {
    e.preventDefault();
    if (!activeBaremTank || newPointDip === '' || newPointLiters === '') return;
    const res = await saveBaremPoint({
      tankId: activeBaremTank.id,
      stationId: activeBaremTank.station_id,
      dipValue: Number(newPointDip),
      dipUnit: activeBaremTank.dip_unit || 'MM',
      liters: Number(newPointLiters),
    });
    if (res && res.ok === false) {
      setStatusBanner(`Lỗi lưu mốc Barem: ${res.error}`);
      return;
    }
    setTestDipInput(Number(newPointDip));
    setNewPointDip('');
    setNewPointLiters('');
    setStatusBanner('✓ Đã lưu mốc Barem mới (quy đổi chuẩn đơn vị MM).');
    setTimeout(() => setStatusBanner(''), 4000);
  };

  const handleDeleteBaremPoint = async (pt) => {
    if (!activeBaremTank) return;
    const dipMm = Number(pt.dip_mm ?? pt.dip ?? 0);
    const vol = Number(pt.volume_liters ?? pt.liters ?? 0);
    if (!window.confirm(`Xác nhận xóa mốc Barem ${dipMm} mm (${vol.toLocaleString('vi-VN')} Lít) khỏi bồn ${activeBaremTank.tank_name}?`)) {
      return;
    }
    const res = await deleteBaremPoint(pt.id, activeBaremTank.id);
    if (res && res.ok === false) {
      setStatusBanner(`Lỗi xóa mốc Barem: ${res.error}`);
    } else {
      setStatusBanner(`✓ Đã xóa mốc Barem ${dipMm} mm.`);
      setTimeout(() => setStatusBanner(''), 4000);
    }
  };

  const handleToggleTankActive = async () => {
    if (!activeBaremTank) return;
    const nextActive = activeBaremTank.is_active === false;
    if (!nextActive) {
      const usage = checkEntityUsage('TANK', activeBaremTank.id, {
        shiftLogs,
        tankLogs,
        pumpNozzles,
      });
      const msg = usage.inUse
        ? `Bồn ${activeBaremTank.tank_name} đang liên kết ${usage.count} dữ liệu (${usage.modules.join(', ')}). Chuyển sang Ngừng hoạt động?`
        : `Xác nhận ngừng hoạt động bồn ${activeBaremTank.tank_name}?`;
      if (!window.confirm(msg)) return;
    }
    const res = await toggleTankActive(activeBaremTank.id, nextActive);
    if (res && res.ok === false) {
      setStatusBanner(`Lỗi đổi trạng thái bồn: ${res.error}`);
    } else {
      setStatusBanner(nextActive ? `✓ Đã kích hoạt lại bồn ${activeBaremTank.tank_name}.` : `✓ Đã ngừng hoạt động bồn ${activeBaremTank.tank_name}.`);
      setTimeout(() => setStatusBanner(''), 4000);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-4">
        <h1 className="text-2xl font-bold text-gray-900">
          TSCĐ & Barem Bồn
        </h1>

        {canManageAssets && (
          <div className="flex flex-wrap items-center gap-2">
            <ExcelImportExportBar
              schemaKey="FIXED_ASSETS"
              exportRows={[
                ...(fixedAssets || []).map((fa) => ({
                  asset_kind: 'TSCD',
                  asset_code: fa.asset_code || fa.code || '',
                  asset_name: fa.asset_name || fa.name || '',
                  station_code: fa.station_code || 'VP',
                  start_date: fa.put_in_use_date || fa.start_date || '',
                  original_cost: Number(fa.original_cost || 0),
                  useful_months: Number(fa.useful_months || 60),
                  opening_accumulated: Number(fa.accumulated_depreciation ?? fa.opening_accumulated ?? 0),
                  expense_account: fa.expense_account || '641',
                })),
                ...(ccdcTools || []).map((cc) => ({
                  asset_kind: 'CCDC',
                  asset_code: cc.tool_code || cc.code || '',
                  asset_name: cc.tool_name || cc.name || '',
                  station_code: cc.station_code || 'VP',
                  start_date: cc.issue_date || cc.start_date || '',
                  original_cost: Number(cc.total_value ?? cc.original_cost ?? 0),
                  useful_months: Number(cc.total_months ?? cc.useful_months ?? 12),
                  opening_accumulated: Number(cc.allocated_value ?? cc.opening_accumulated ?? 0),
                  expense_account: cc.expense_account || '641',
                })),
              ]}
              onImportRows={async (validRows) => {
                let count = 0;
                for (const r of validRows) {
                  const kind = String(r.asset_kind || 'TSCD').trim().toUpperCase();
                  if (kind.includes('CCDC') || kind.includes('242')) {
                    await Promise.resolve(
                      addCcdcTool?.({
                        tool_code: r.asset_code,
                        tool_name: r.asset_name,
                        station_code: r.station_code || 'VP',
                        issue_date: r.start_date,
                        total_value: Number(r.original_cost || 0),
                        total_months: Math.max(1, Number(r.useful_months || 12)),
                        allocated_value: Number(r.opening_accumulated || 0),
                        expense_account: r.expense_account || '641',
                      })
                    );
                  } else {
                    await Promise.resolve(
                      addFixedAsset?.({
                        asset_code: r.asset_code,
                        asset_name: r.asset_name,
                        station_code: r.station_code || 'VP',
                        put_in_use_date: r.start_date,
                        original_cost: Number(r.original_cost || 0),
                        useful_months: Math.max(1, Number(r.useful_months || 60)),
                        accumulated_depreciation: Number(r.opening_accumulated || 0),
                        expense_account: r.expense_account || '641',
                      })
                    );
                  }
                  count += 1;
                }
                return { importedCount: count };
              }}
              onNotify={({ text }) => {
                setStatusBanner(text);
                setTimeout(() => setStatusBanner(''), 5500);
              }}
            />
            <input
              type="month"
              value={depreciationMonth}
              onChange={(e) => setDepreciationMonth(e.target.value)}
              className="px-3 py-2 bg-white border border-gray-200 rounded-lg text-xs font-bold"
            />
            <button
              onClick={handleRunDepreciation}
              className="px-4 py-2 bg-[var(--teal)] text-white rounded-lg text-xs font-semibold hover:bg-[var(--teal)] flex items-center gap-1.5"
            >
              <i className="ph ph-calculator"></i> + Trích khấu hao
            </button>
          </div>
        )}
      </div>

      {statusBanner && (
        <div className="p-3.5 rounded-[var(--radius-md)] bg-green-50 border border-green-200 text-xs font-bold text-green-800">
          {statusBanner}
        </div>
      )}

      {/* 3 Sub-tabs */}
      <div className="flex flex-wrap gap-2 bg-white p-2 rounded-[var(--radius-md)] border border-gray-100">
        {[
          { id: 'BAREM', label: 'Barem bồn chứa', icon: 'ph-ruler' },
          { id: 'ASSETS', label: 'Tài sản cố định', icon: 'ph-gas-pump' },
          { id: 'CCDC', label: 'Công cụ dụng cụ', icon: 'ph-wrench' },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveSubTab(tab.id)}
            className={`px-3.5 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors ${
              activeSubTab === tab.id
                ? 'bg-[var(--teal)] text-white'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <i className={`ph ${tab.icon}`}></i> {tab.label}
          </button>
        ))}
      </div>

      {/* =====================================================================
          TAB 1: BẢNG TRA BAREM QUY ĐỔI THƯỚC ĐO BỒN CHỨA (CM/MM -> LÍT)
         ===================================================================== */}
      {activeSubTab === 'BAREM' && (
        <div className="space-y-4">
          {canManageAssets && (
            <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-gray-100 rounded-[var(--radius-md)] px-4 py-3">
              <div className="text-xs text-slate-600">
                Quản lý danh mục <b>Bồn chứa xăng dầu</b> và bảng <b>Barem chuẩn MM</b> (tự quy đổi 1 CM = 10 MM).
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditingTank(null);
                    setShowTankModal(true);
                  }}
                  className="px-3.5 py-1.5 bg-[var(--teal)] text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <i className="ph ph-plus-circle text-sm"></i> + Thêm Bồn chứa
                </button>
                {activeBaremTank && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingTank(activeBaremTank);
                        setShowTankModal(true);
                      }}
                      className="px-3 py-1.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-semibold cursor-pointer"
                    >
                      Sửa Bồn
                    </button>
                    <button
                      type="button"
                      onClick={handleToggleTankActive}
                      className="px-3 py-1.5 bg-white border border-rose-200 text-rose-600 hover:bg-rose-50 rounded-lg text-xs font-semibold cursor-pointer"
                    >
                      {activeBaremTank.is_active === false ? 'Kích hoạt lại Bồn' : 'Ngừng hoạt động Bồn'}
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {tankBaremTables.length === 0 ? (
            <div className="bg-white border border-dashed border-slate-300 rounded-[var(--radius-md)] p-10 text-center space-y-3">
              <i className="ph ph-cylinder text-3xl text-slate-300"></i>
              <p className="text-sm font-bold text-slate-800">Chưa có bồn chứa nào trong Cơ sở dữ liệu</p>
              <p className="text-xs text-slate-500">
                Nhấn <b>+ Thêm Bồn chứa</b> để khai báo bồn gắn với trạm và mặt hàng thật, sau đó nạp mốc Barem.
              </p>
              {canManageAssets && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingTank(null);
                    setShowTankModal(true);
                  }}
                  className="px-4 py-2 bg-[var(--teal)] text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <i className="ph ph-plus"></i> Tạo Bồn chứa đầu tiên
                </button>
              )}
            </div>
          ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Cột Trái: Máy tính nội suy Barem trực quan */}
          <div className="lg:col-span-5 bg-white border border-gray-100 rounded-[var(--radius-md)] p-6 space-y-5">
            <div>
              <h2 className="text-base font-bold text-gray-900">
                Công Cụ Tra Nhanh Barem Bồn Chứa (Nội Suy Tự Động)
              </h2>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-gray-700 mb-1">
                  Chọn Bồn / Hầm Chứa Tại Trạm:
                </label>
                <select
                  value={selectedTankId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedTankId(nextId);
                    const found = tankBaremTables.find((t) => sameStationId(t.id, nextId));
                    if (found && found.points?.[0]) {
                      const dipMm = Number(found.points[0].dip_mm ?? found.points[0].dip ?? 0);
                      setTestDipInput(found.dip_unit === 'CM' ? dipMm / 10 : dipMm);
                    }
                  }}
                  className="w-full px-3 py-2.5 border border-gray-200 rounded-lg font-bold text-gray-900"
                >
                  {tankBaremTables.map((tb) => (
                    <option key={tb.id} value={tb.id}>
                      [{tb.station_code || '—'}] {tb.tank_name} ({tb.item_code || tb.fuel_type})
                      {tb.is_active === false ? ' - Ngừng' : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-bold text-gray-700 mb-1">
                  Nhập số đo thước thực tế ({activeBaremTank?.dip_unit || 'MM'}):
                  {activeBaremTank?.dip_unit === 'CM' && (
                    <span className="ml-1.5 font-normal text-slate-500">
                      (Quy đổi chuẩn: <b>{testDipMm.toLocaleString('vi-VN')} mm</b>)
                    </span>
                  )}
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  value={testDipInput}
                  onChange={(e) => setTestDipInput(e.target.value)}
                  className="w-full px-3 py-2.5 border border-[var(--teal)]/30 bg-[var(--teal-soft)]/30 rounded-lg font-mono text-lg font-bold text-[var(--teal)]"
                />
              </div>

              <div className="p-4 rounded-[var(--radius-md)] bg-green-50 border border-green-200 space-y-1">
                <span className="text-[11px] font-bold text-green-700">
                  Kết quả quy đổi Barem chuẩn (ở {testDipMm.toLocaleString('vi-VN')} mm):
                </span>
                <div className="text-2xl font-bold text-green-800 font-mono">
                  {interpolatedLiters.toLocaleString('vi-VN')} Lít
                </div>
                <p className="text-[11px] text-green-700">
                  Tỷ lệ lấp đầy hầm chứa:{' '}
                  <b>
                    {(
                      (interpolatedLiters /
                        Math.max(1, Number(activeBaremTank?.max_capacity || activeBaremTank?.capacity_liters || 25000))) *
                      100
                    ).toFixed(1)}
                    %
                  </b>{' '}
                  (Sức chứa tối đa: {formatVND(activeBaremTank?.max_capacity || activeBaremTank?.capacity_liters)} Lít)
                </p>
              </div>
            </div>

            {/* Form bổ sung mốc Barem thực tế */}
            {canManageAssets && (
              <form
                onSubmit={handleAddBaremPoint}
                className="pt-4 border-t border-gray-100 space-y-2.5 text-xs"
              >
                <p className="font-bold text-gray-800">
                  + Nạp Thêm / Cập Nhật Mốc Barem ({activeBaremTank?.dip_unit || 'MM'} → lưu chuẩn MM):
                </p>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    required
                    placeholder={`Mốc (${activeBaremTank?.dip_unit || 'MM'})`}
                    value={newPointDip}
                    onChange={(e) => setNewPointDip(e.target.value)}
                    className="px-2.5 py-2 border border-gray-200 rounded-lg font-mono"
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    required
                    placeholder="Số Lít chuẩn"
                    value={newPointLiters}
                    onChange={(e) => setNewPointLiters(e.target.value)}
                    className="px-2.5 py-2 border border-gray-200 rounded-lg font-mono"
                  />
                  <button
                    type="submit"
                    className="py-2 bg-[var(--teal)] text-white rounded-lg font-bold hover:opacity-95 cursor-pointer"
                  >
                    Lưu Mốc
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Cột Phải: Bảng tra các mốc chuẩn của Bồn đang chọn */}
          <div className="lg:col-span-7 bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-gray-900">
                  Bảng Mốc Barem Chuẩn: {activeBaremTank?.tank_name}
                </h3>
                <p className="text-xs text-gray-500">
                  Trạm: <b>{activeBaremTank?.station_name || activeBaremTank?.station_code}</b> • Thước nhập:{' '}
                  <b>{activeBaremTank?.dip_unit || 'MM'}</b> • Lưu chuẩn: <b>MM</b> • Định mức hao hụt:{' '}
                  <b>{Number(activeBaremTank?.allowed_loss_percent ?? 0.12)}%</b>
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                    <th className="px-4 py-3">STT</th>
                    <th className="px-4 py-3 text-right">Chiều Cao Chuẩn (MM)</th>
                    <th className="px-4 py-3 text-right">Quy Đổi (CM)</th>
                    <th className="px-4 py-3 text-right">Thể Tích (Lít)</th>
                    <th className="px-4 py-3 text-right">Trống Còn Lại (Lít)</th>
                    {canManageAssets && <th className="px-4 py-3 text-right">Xóa</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {(activeBaremTank?.points || []).length === 0 ? (
                    <tr>
                      <td colSpan={canManageAssets ? 6 : 5} className="py-10 text-center text-slate-400">
                        <div className="flex flex-col items-center justify-center gap-2">
                          <i className="ph ph-cylinder text-2xl text-slate-300"></i>
                          <span className="font-semibold text-slate-600">Chưa có mốc barem nào cho bồn này</span>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    <>
                      {(activeBaremTank?.points || []).map((pt, idx) => {
                        const dipMm = Number(pt.dip_mm ?? pt.dip ?? 0);
                        const vol = Number(pt.volume_liters ?? pt.liters ?? 0);
                        const maxCap = Number(activeBaremTank?.max_capacity || activeBaremTank?.capacity_liters || 25000);
                        return (
                          <tr key={pt.id || idx} className="hover:bg-slate-50/70 transition-colors">
                            <td className="px-4 py-2.5 font-mono text-slate-500">#{idx + 1}</td>
                            <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-teal-700">
                              {dipMm.toLocaleString('vi-VN')} mm
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums font-mono text-slate-500">
                              {(dipMm / 10).toLocaleString('vi-VN')} cm
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-slate-900">
                              {vol.toLocaleString('vi-VN')} Lít
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums font-mono text-slate-600">
                              {Math.max(0, maxCap - vol).toLocaleString('vi-VN')} Lít
                            </td>
                            {canManageAssets && (
                              <td className="px-4 py-2.5 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleDeleteBaremPoint(pt)}
                                  className="text-rose-500 hover:text-rose-700 font-semibold cursor-pointer"
                                >
                                  Xóa
                                </button>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                      <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                        <td colSpan={3} className="px-4 py-3 tracking-wider text-xs">
                          DUNG TÍCH BỒN CHỨA TỐI ĐA
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                          {Number(activeBaremTank?.max_capacity || activeBaremTank?.capacity_liters || 0).toLocaleString('vi-VN')} Lít
                        </td>
                        <td colSpan={canManageAssets ? 2 : 1} className="px-4 py-3 text-right text-xs text-slate-500 font-normal italic">
                          Barem kỹ thuật chuẩn MM
                        </td>
                      </tr>
                    </>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
          )}

          <TankFormModal
            isOpen={showTankModal}
            onClose={() => {
              setShowTankModal(false);
              setEditingTank(null);
            }}
            editingTank={editingTank}
            stations={stations}
            fuelCategories={fuelCategories}
            pumpNozzles={pumpNozzles}
            tankLogs={tankLogs}
            onSaveTank={saveTank}
          />
        </div>
      )}

      {/* =====================================================================
          TAB 2: SỔ TÀI SẢN CỐ ĐỊNH (MẪU S09-DN - TK 211 / TK 2141)
         ===================================================================== */}
      {activeSubTab === 'ASSETS' && (
        <div className="space-y-6">
          {canManageAssets && (
            <form
              onSubmit={handleCreateAsset}
              className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs"
            >
              <div className="lg:col-span-2">
                <label className="block font-semibold text-gray-600 mb-1">
                  Tên Tài Sản Cố Định Mới (Trụ bơm, bồn chứa, xe bồn...) *
                </label>
                <input
                  type="text"
                  required
                  placeholder="VD: Trụ bơm điện tử 2 vòi Gilbarco..."
                  value={assetForm.asset_name}
                  onChange={(e) =>
                    setAssetForm({ ...assetForm, asset_name: e.target.value })
                  }
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg font-semibold"
                />
              </div>

              <div>
                <label className="block font-semibold text-gray-600 mb-1">Đơn vị sử dụng</label>
                <select
                  value={assetForm.station_code}
                  onChange={(e) =>
                    setAssetForm({
                      ...assetForm,
                      station_code: e.target.value,
                      expense_account: e.target.value === 'VP' ? '642' : '641',
                    })
                  }
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg font-bold"
                >
                  {stations.map((s) => (
                    <option key={s.id} value={s.station_code}>
                      {s.station_code}
                    </option>
                  ))}
                  <option value="VP">Khối Văn Phòng (TK 642)</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-gray-600 mb-1">
                  Nguyên giá (VNĐ) & Số tháng KH
                </label>
                <div className="flex gap-1.5">
                  <CurrencyInput
                    required
                    value={assetForm.original_cost}
                    onChange={(val) =>
                      setAssetForm({ ...assetForm, original_cost: val })
                    }
                    className="w-2/3 px-2.5 py-2 border border-gray-200 rounded-lg font-bold"
                  />
                  <input
                    type="number"
                    required
                    value={assetForm.useful_months}
                    onChange={(e) =>
                      setAssetForm({ ...assetForm, useful_months: e.target.value })
                    }
                    className="w-1/3 px-2 py-2 border border-gray-200 rounded-lg font-bold text-center"
                  />
                </div>
              </div>

              <div className="flex items-end">
                <button
                  type="submit"
                  className="w-full py-2 bg-[var(--teal)] text-white rounded-lg font-bold hover:bg-[var(--teal)]"
                >
                  + Ghi Tăng TSCĐ
                </button>
              </div>
            </form>
          )}

          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                  <th className="p-3">Mã / Tên Tài Sản Cố Định</th>
                  <th className="p-3">Bộ Phận / Trạm (Điều Chuyển)</th>
                  <th className="p-3 text-right">Nguyên Giá (TK 211)</th>
                  <th className="p-3 text-right">Khấu Hao / Tháng</th>
                  <th className="p-3 text-right">Hao Mòn Lũy Kế (2141)</th>
                  <th className="p-3 text-right">Giá Trị Còn Lại</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {fixedAssets.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-400">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <i className="ph ph-buildings text-2xl text-slate-300"></i>
                        <span className="font-semibold text-slate-600">Chưa có tài sản cố định nào trong danh mục</span>
                      </div>
                    </td>
                  </tr>
                ) : (
                  <>
                    {fixedAssets.map((a) => {
                      const monthlyDep = Math.round(
                        Number(a.original_cost) / Math.max(1, Number(a.useful_months))
                      );
                      const netBook = Math.max(
                        0,
                        Number(a.original_cost) - Number(a.accumulated_depreciation)
                      );
                      return (
                        <tr key={a.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="p-3">
                            <div className="font-bold text-slate-900">
                              {a.asset_code} • {a.asset_name}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Ngày đưa vào SD: {a.put_in_use_date} • Thời gian KH: {a.useful_months} tháng
                            </div>
                          </td>
                          <td className="p-3">
                            <select
                              disabled={!canManageAssets}
                              value={a.station_code}
                              onChange={(e) => transferAssetStation(a.id, e.target.value)}
                              className="px-2 py-1 border border-slate-200 rounded font-semibold bg-white text-xs"
                            >
                              {stations.map((s) => (
                                <option key={s.id} value={s.station_code}>
                                  {s.station_code} (TK 641)
                                </option>
                              ))}
                              <option value="VP">Văn Phòng / Vận Tải</option>
                            </select>
                          </td>
                          <td className="p-3 text-right tabular-nums font-bold text-slate-900">{formatVND(a.original_cost)} ₫</td>
                          <td className="p-3 text-right tabular-nums font-semibold text-teal-700">
                            {formatVND(monthlyDep)} ₫/tháng
                          </td>
                          <td className="p-3 text-right tabular-nums font-mono text-slate-600">
                            {formatVND(a.accumulated_depreciation)} ₫
                          </td>
                          <td className="p-3 text-right tabular-nums font-mono font-bold text-slate-900">
                            {formatVND(netBook)} ₫
                          </td>
                        </tr>
                      );
                    })}
                    <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                      <td colSpan={2} className="p-3  tracking-wider text-xs">
                        TỔNG CỘNG TÀI SẢN CỐ ĐỊNH ({fixedAssets.length} TSCĐ)
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                        {formatVND(fixedAssets.reduce((s, a) => s + Number(a.original_cost || 0), 0))} ₫
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-teal-900">
                        {formatVND(fixedAssets.reduce((s, a) => s + Math.round(Number(a.original_cost || 0) / Math.max(1, Number(a.useful_months || 1))), 0))} ₫/tháng
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-slate-700">
                        {formatVND(fixedAssets.reduce((s, a) => s + Number(a.accumulated_depreciation || 0), 0))} ₫
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-slate-900 text-sm">
                        {formatVND(fixedAssets.reduce((s, a) => s + Math.max(0, Number(a.original_cost || 0) - Number(a.accumulated_depreciation || 0)), 0))} ₫
                      </td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* =====================================================================
          TAB 3: CÔNG CỤ DỤNG CỤ & CHI PHÍ TRẢ TRƯỚC (TK 242)
         ===================================================================== */}
      {activeSubTab === 'CCDC' && (
        <div className="space-y-6">
          {canManageAssets && (
            <form
              onSubmit={handleCreateTool}
              className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs"
            >
              {ccdcCatalogItems.length > 0 && (
                <div className="sm:col-span-2 lg:col-span-5 bg-teal-50/50 p-2.5 rounded-lg border border-teal-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-teal-800">
                    <i className="ph ph-package text-base text-teal-600"></i>
                    <span>Chọn nhanh từ Danh mục CCDC (TK 153):</span>
                  </div>
                  <select
                    onChange={(e) => {
                      const picked = ccdcCatalogItems.find((c) => c.item_code === e.target.value);
                      if (picked) {
                        setToolForm((prev) => ({
                          ...prev,
                          tool_name: `${picked.item_name} (${picked.unit})`,
                        }));
                      }
                    }}
                    defaultValue=""
                    className="px-3 py-1 bg-white border border-teal-200 rounded-lg text-slate-800 font-semibold focus:outline-none"
                  >
                    <option value="">-- Chọn mã CCDC chuẩn để tự điền tên & ĐVT --</option>
                    {ccdcCatalogItems.map((c) => (
                      <option key={c.id} value={c.item_code}>
                        [{c.item_code}] {c.item_name} ({c.unit})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="lg:col-span-2">
                <label className="block font-semibold text-gray-600 mb-1">
                  Tên CCDC / Chi phí trả trước (Bảo hiểm, PCCC, Kiểm định...) *
                </label>
                <input
                  type="text"
                  required
                  placeholder="VD: Bảo hiểm cháy nổ bắt buộc năm 2027..."
                  value={toolForm.tool_name}
                  onChange={(e) =>
                    setToolForm({ ...toolForm, tool_name: e.target.value })
                  }
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg font-semibold"
                />
              </div>

              <div>
                <label className="block font-semibold text-gray-600 mb-1">Trạm sử dụng</label>
                <select
                  value={toolForm.station_code}
                  onChange={(e) =>
                    setToolForm({
                      ...toolForm,
                      station_code: e.target.value,
                      expense_account: e.target.value === 'VP' ? '642' : '641',
                    })
                  }
                  className="w-full px-3 py-2 border border-gray-200 rounded-lg font-bold"
                >
                  {stations.map((s) => (
                    <option key={s.id} value={s.station_code}>
                      {s.station_code}
                    </option>
                  ))}
                  <option value="VP">Khối Văn Phòng</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-gray-600 mb-1">
                  Giá trị (VNĐ) & Số kỳ phân bổ
                </label>
                <div className="flex gap-1.5">
                  <CurrencyInput
                    required
                    value={toolForm.total_value}
                    onChange={(val) =>
                      setToolForm({ ...toolForm, total_value: val })
                    }
                    className="w-2/3 px-2.5 py-2 border border-gray-200 rounded-lg font-bold"
                  />
                  <input
                    type="number"
                    required
                    value={toolForm.total_months}
                    onChange={(e) =>
                      setToolForm({ ...toolForm, total_months: e.target.value })
                    }
                    className="w-1/3 px-2 py-2 border border-gray-200 rounded-lg font-bold text-center"
                  />
                </div>
              </div>

              <div className="flex items-end">
                <button
                  type="submit"
                  className="w-full py-2 bg-[var(--teal)] text-white rounded-lg font-bold hover:bg-[var(--teal)]"
                >
                  + Ghi Tăng CCDC (242)
                </button>
              </div>
            </form>
          )}

          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                  <th className="p-3">Mã / Tên CCDC & Chi Phí Trả Trước</th>
                  <th className="p-3">Đơn Vị</th>
                  <th className="p-3 text-right">Tổng Giá Trị</th>
                  <th className="p-3 text-center">Tiến Độ Phân Bổ</th>
                  <th className="p-3 text-right">Mức Phân Bổ / Tháng</th>
                  <th className="p-3 text-right">Giá Trị Còn Lại (TK 242)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {ccdcTools.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-400">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <i className="ph ph-wrench text-2xl text-slate-300"></i>
                        <span className="font-semibold text-slate-600">Chưa có công cụ dụng cụ nào trong danh mục</span>
                      </div>
                    </td>
                  </tr>
                ) : (
                  <>
                    {ccdcTools.map((c) => {
                      const monthlyAlloc = Math.round(
                        Number(c.total_value) / Math.max(1, Number(c.total_months))
                      );
                      const remainingVal = Math.max(
                        0,
                        Number(c.total_value) - monthlyAlloc * Number(c.allocated_months)
                      );
                      return (
                        <tr key={c.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="p-3 font-bold text-slate-900">
                            {c.tool_code} • {c.tool_name}
                          </td>
                          <td className="p-3 font-semibold text-slate-700">{c.station_code}</td>
                          <td className="p-3 text-right tabular-nums font-bold text-slate-900">{formatVND(c.total_value)} ₫</td>
                          <td className="p-3 text-center tabular-nums font-mono">
                            {c.allocated_months} / {c.total_months} kỳ
                          </td>
                          <td className="p-3 text-right tabular-nums font-semibold text-teal-700">
                            {formatVND(monthlyAlloc)} ₫/tháng
                          </td>
                          <td className="p-3 text-right tabular-nums font-bold text-emerald-700">
                            {formatVND(remainingVal)} ₫
                          </td>
                        </tr>
                      );
                    })}
                    <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                      <td colSpan={2} className="p-3  tracking-wider text-xs">
                        TỔNG CỘNG CCDC & CHI PHÍ TRẢ TRƯỚC ({ccdcTools.length} MỤC)
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                        {formatVND(ccdcTools.reduce((s, c) => s + Number(c.total_value || 0), 0))} ₫
                      </td>
                      <td className="p-3 text-center tabular-nums text-xs text-slate-500 font-normal">
                        Theo dõi phân bổ
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-teal-900">
                        {formatVND(ccdcTools.reduce((s, c) => s + Math.round(Number(c.total_value || 0) / Math.max(1, Number(c.total_months || 1))), 0))} ₫/tháng
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-emerald-800 text-sm">
                        {formatVND(ccdcTools.reduce((s, c) => {
                          const m = Math.round(Number(c.total_value || 0) / Math.max(1, Number(c.total_months || 1)));
                          return s + Math.max(0, Number(c.total_value || 0) - m * Number(c.allocated_months || 0));
                        }, 0))} ₫
                      </td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
