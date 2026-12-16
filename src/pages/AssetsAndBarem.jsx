import React, { useState, useMemo, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData, lookupTankBaremLiters } from '../contexts/DataContext';
import CurrencyInput from '../components/CurrencyInput';
import TankFormModal from '../components/infrastructure/TankFormModal';
import { sameStationId } from '../services/stationInfrastructureService';
import { checkEntityUsage } from '../utils/deleteGuard';
import ExcelImportExportBar from '../components/ExcelImportExportBar';
import { getTodayVN, getCurrentMonthVN } from '../utils/vnDate';

export default function AssetsAndBarem() {
  const { userProfile } = useAuth();
  const {
    stations = [],
    fixedAssets = [],
    ccdcTools = [],
    openingBalances = {},
    tankBaremTables = [],
    fuelCategories = [],
    pumpNozzles = [],
    tankLogs = [],
    shiftLogs = [],
    itemsCatalog = [],
    addFixedAsset,
    updateFixedAsset,
    transferAssetStation,
    addCcdcTool,
    updatePrepaidTool,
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
  const [depreciationMonth, setDepreciationMonth] = useState(() => getCurrentMonthVN());
  const [statusBanner, setStatusBanner] = useState('');
  const [showTankModal, setShowTankModal] = useState(false);
  const [editingTank, setEditingTank] = useState(null);
  const [editingRecord, setEditingRecord] = useState(null); // { kind: 'TSCD'|'CCDC', id, code, name, original_cost, accumulated, months }
  const [isSavingRecord, setIsSavingRecord] = useState(false);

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
  const [assetForm, setAssetForm] = useState(() => ({
    asset_name: '',
    station_code: stations?.[0]?.station_code || '',
    put_in_use_date: getTodayVN(),
    original_cost: 65000000,
    useful_months: 60,
    expense_account: '641',
  }));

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

  // Đối chiếu tự động Sổ TSCĐ (211/213/214) & Sổ CCDC (242) với Số dư Đầu kỳ Kế toán
  const openingReconciliation = useMemo(() => {
    const openAccs = Array.isArray(openingBalances?.accounts)
      ? openingBalances.accounts
      : Array.isArray(openingBalances)
      ? openingBalances
      : [];

    let ob211And213 = 0;
    let ob214 = 0;
    let ob242 = 0;
    openAccs.forEach((o) => {
      const code = String(o?.account_code || o?.accountCode || o?.code || '').trim().toUpperCase();
      const dr = Number(o?.opening_debit ?? o?.debitOpening ?? o?.initial_debit ?? 0);
      const cr = Number(o?.opening_credit ?? o?.creditOpening ?? o?.initial_credit ?? 0);
      if (code.startsWith('211') || code.startsWith('213')) {
        ob211And213 += dr - cr;
      } else if (code.startsWith('214')) {
        ob214 += cr - dr;
      } else if (code.startsWith('242')) {
        ob242 += dr - cr;
      }
    });

    const bookAssetCost = (fixedAssets || []).reduce((s, a) => s + Number(a.original_cost || 0), 0);
    const bookAssetAccum = (fixedAssets || []).reduce((s, a) => s + Number(a.accumulated_depreciation || 0), 0);
    const bookAssetNet = (fixedAssets || []).reduce(
      (s, a) => s + Math.max(0, Number(a.original_cost || 0) - Number(a.accumulated_depreciation || 0)),
      0
    );

    const bookCcdcRemaining = (ccdcTools || []).reduce((s, c) => {
      const cost = Number(c.total_value ?? c.original_cost ?? 0);
      const alloc = Math.min(
        cost,
        Math.max(0, Number(c.allocated_amount ?? c.allocated_value ?? c.opening_accumulated ?? 0))
      );
      const rem = c.status === 'FULLY_ALLOCATED' ? 0 : Math.max(0, cost - alloc);
      return s + rem;
    }, 0);

    return {
      hasOpeningData: openAccs.length > 0,
      obAssetCost: Math.round(ob211And213),
      obAssetAccum: Math.round(ob214),
      obAssetNet: Math.round(ob211And213 - ob214),
      bookAssetCost: Math.round(bookAssetCost),
      bookAssetAccum: Math.round(bookAssetAccum),
      bookAssetNet: Math.round(bookAssetNet),
      assetCostDiff: Math.round(bookAssetCost - ob211And213),
      assetAccumDiff: Math.round(bookAssetAccum - ob214),
      assetNetDiff: Math.round(bookAssetNet - (ob211And213 - ob214)),
      ob242: Math.round(ob242),
      bookCcdcRemaining: Math.round(bookCcdcRemaining),
      ccdcDiff: Math.round(bookCcdcRemaining - ob242),
    };
  }, [openingBalances, fixedAssets, ccdcTools]);

  const handleMarkCcdcFullyAllocated = async (tool) => {
    if (!tool || typeof updatePrepaidTool !== 'function') return;
    const cost = Math.round(Number(tool.total_value ?? tool.original_cost ?? 0));
    const months = Math.max(1, Number(tool.total_months ?? tool.useful_months ?? tool.allocation_months ?? 12));
    try {
      await updatePrepaidTool(tool.id, {
        original_cost: cost,
        allocated_amount: cost,
        remaining_amount: 0,
        allocation_months: months,
        status: 'FULLY_ALLOCATED',
      });
      setStatusBanner(`✓ Đã chốt phân bổ hết CCDC ${tool.tool_code} (Còn lại: 0 ₫, mức phân bổ tháng: 0 ₫/tháng).`);
      setTimeout(() => setStatusBanner(''), 5000);
    } catch (err) {
      setStatusBanner(`Lỗi cập nhật CCDC: ${err?.message || 'Không thể lưu lên Supabase'}`);
    }
  };

  const handleMarkAssetFullyDepreciated = async (asset) => {
    if (!asset || typeof updateFixedAsset !== 'function') return;
    const cost = Math.round(Number(asset.original_cost || 0));
    try {
      await updateFixedAsset(asset.id, {
        original_cost: cost,
        accumulated_depreciation: cost,
        residual_value: 0,
        status: 'FULLY_DEPRECIATED',
      });
      setStatusBanner(`✓ Đã chốt khấu hao hết TSCĐ ${asset.asset_code} (Giá trị còn lại: 0 ₫, khấu hao tháng: 0 ₫/tháng).`);
      setTimeout(() => setStatusBanner(''), 5000);
    } catch (err) {
      setStatusBanner(`Lỗi cập nhật TSCĐ: ${err?.message || 'Không thể lưu lên Supabase'}`);
    }
  };

  const handleSaveEditRecord = async (e) => {
    e.preventDefault();
    if (!editingRecord) return;
    const cost = Math.max(0, Math.round(Number(editingRecord.original_cost || 0)));
    const accum = Math.min(cost, Math.max(0, Math.round(Number(editingRecord.accumulated || 0))));
    const months = Math.max(1, Number(editingRecord.months || 12));
    const remaining = Math.max(0, cost - accum);

    setIsSavingRecord(true);
    try {
      if (editingRecord.kind === 'CCDC') {
        await updatePrepaidTool?.(editingRecord.id, {
          tool_name: editingRecord.name,
          original_cost: cost,
          allocated_amount: accum,
          remaining_amount: remaining,
          allocation_months: months,
          status: remaining <= 0 && cost > 0 ? 'FULLY_ALLOCATED' : 'ACTIVE',
        });
        setStatusBanner(`✓ Đã cập nhật CCDC ${editingRecord.code} lên Supabase.`);
      } else {
        await updateFixedAsset?.(editingRecord.id, {
          asset_name: editingRecord.name,
          original_cost: cost,
          accumulated_depreciation: accum,
          residual_value: remaining,
          useful_life_months: months,
          status: remaining <= 0 && cost > 0 ? 'FULLY_DEPRECIATED' : 'ACTIVE',
        });
        setStatusBanner(`✓ Đã cập nhật TSCĐ ${editingRecord.code} lên Supabase.`);
      }
      setEditingRecord(null);
      setTimeout(() => setStatusBanner(''), 5000);
    } catch (err) {
      setStatusBanner(`Lỗi lưu chỉnh sửa: ${err?.message || 'Không thể cập nhật Supabase'}`);
    } finally {
      setIsSavingRecord(false);
    }
  };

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
                  opening_accumulated: Number(cc.allocated_amount ?? cc.allocated_value ?? cc.opening_accumulated ?? 0),
                  expense_account: cc.expense_account || '641',
                })),
              ]}
              onImportRows={async (validRows) => {
                let count = 0;
                for (const r of validRows) {
                  const kind = String(r.asset_kind || 'TSCD').trim().toUpperCase();
                  const cleanCode = String(r.asset_code || '').trim();
                  const cost = Math.round(Number(r.original_cost || 0));
                  const accum = Math.min(cost, Math.max(0, Math.round(Number(r.opening_accumulated || 0))));
                  const remaining = Math.max(0, cost - accum);

                  if (kind.includes('CCDC') || kind.includes('242')) {
                    const months = Math.max(1, Number(r.useful_months || 12));
                    const existingTool = (ccdcTools || []).find(
                      (t) => cleanCode && String(t.tool_code || t.code || '').trim().toUpperCase() === cleanCode.toUpperCase()
                    );
                    if (existingTool && typeof updatePrepaidTool === 'function') {
                      await updatePrepaidTool(existingTool.id, {
                        tool_name: r.asset_name,
                        original_cost: cost,
                        allocated_amount: accum,
                        remaining_amount: remaining,
                        allocation_months: months,
                        expense_account: r.expense_account || '6423',
                        status: remaining <= 0 && cost > 0 ? 'FULLY_ALLOCATED' : 'ACTIVE',
                      });
                    } else {
                      await Promise.resolve(
                        addCcdcTool?.({
                          tool_code: cleanCode,
                          tool_name: r.asset_name,
                          station_code: r.station_code || 'VP',
                          issue_date: r.start_date,
                          total_value: cost,
                          total_months: months,
                          allocated_amount: accum,
                          allocated_value: accum,
                          opening_accumulated: accum,
                          expense_account: r.expense_account || '6423',
                          status: remaining <= 0 && cost > 0 ? 'FULLY_ALLOCATED' : 'ACTIVE',
                        })
                      );
                    }
                  } else {
                    const months = Math.max(1, Number(r.useful_months || 60));
                    const existingAsset = (fixedAssets || []).find(
                      (a) => cleanCode && String(a.asset_code || a.code || '').trim().toUpperCase() === cleanCode.toUpperCase()
                    );
                    if (existingAsset && typeof updateFixedAsset === 'function') {
                      await updateFixedAsset(existingAsset.id, {
                        asset_name: r.asset_name,
                        original_cost: cost,
                        accumulated_depreciation: accum,
                        residual_value: remaining,
                        useful_life_months: months,
                        expense_account: r.expense_account || '6414',
                        status: remaining <= 0 && cost > 0 ? 'FULLY_DEPRECIATED' : 'ACTIVE',
                      });
                    } else {
                      await Promise.resolve(
                        addFixedAsset?.({
                          asset_code: cleanCode,
                          asset_name: r.asset_name,
                          station_code: r.station_code || 'VP',
                          put_in_use_date: r.start_date,
                          original_cost: cost,
                          useful_months: months,
                          accumulated_depreciation: accum,
                          expense_account: r.expense_account || '6414',
                          status: remaining <= 0 && cost > 0 ? 'FULLY_DEPRECIATED' : 'ACTIVE',
                        })
                      );
                    }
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
          TAB 2: SỔ TÀI SẢN CỐ ĐỊNH (MẪU S09-DN - TK 211 / 213 / 214)
         ===================================================================== */}
      {activeSubTab === 'ASSETS' && (
        <div className="space-y-4">
          {/* Thanh đối chiếu tự động Sổ TSCĐ vs Số dư Đầu kỳ (TK 211/213 & 214) */}
          <div
            className={`p-4 rounded-[var(--radius-md)] border text-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
              !openingReconciliation.hasOpeningData
                ? 'bg-slate-50 border-slate-200 text-slate-700'
                : openingReconciliation.assetCostDiff === 0 && openingReconciliation.assetAccumDiff === 0
                ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                : 'bg-amber-50/80 border-amber-200 text-amber-950'
            }`}
          >
            <div className="space-y-1">
              <div className="font-bold flex items-center gap-1.5">
                <i
                  className={`ph text-base ${
                    !openingReconciliation.hasOpeningData
                      ? 'ph-info text-slate-500'
                      : openingReconciliation.assetCostDiff === 0 && openingReconciliation.assetAccumDiff === 0
                      ? 'ph-check-circle text-emerald-600'
                      : 'ph-warning-circle text-amber-600'
                  }`}
                />
                <span>
                  {!openingReconciliation.hasOpeningData
                    ? 'Đối chiếu Số dư Đầu kỳ TSCĐ (Chưa nạp Số dư ĐK 211/213/214)'
                    : openingReconciliation.assetCostDiff === 0 && openingReconciliation.assetAccumDiff === 0
                    ? '✓ Sổ Tài sản cố định KHỚP 100% với Số dư Đầu kỳ (TK 211/213 & TK 214)'
                    : '⚠ Sổ Tài sản cố định đang LỆCH với Số dư Đầu kỳ (TK 211/213 & TK 214)'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px]">
                <span>
                  Nguyên giá (211+213): Sổ TSCĐ <b>{formatVND(openingReconciliation.bookAssetCost)} ₫</b> vs ĐK{' '}
                  <b>{formatVND(openingReconciliation.obAssetCost)} ₫</b>
                  {openingReconciliation.assetCostDiff !== 0 && (
                    <span className="ml-1 text-rose-700 font-bold">
                      (Lệch {openingReconciliation.assetCostDiff > 0 ? '+' : ''}{formatVND(openingReconciliation.assetCostDiff)} ₫)
                    </span>
                  )}
                </span>
                <span>
                  Hao mòn lũy kế (214): Sổ TSCĐ <b>{formatVND(openingReconciliation.bookAssetAccum)} ₫</b> vs ĐK{' '}
                  <b>{formatVND(openingReconciliation.obAssetAccum)} ₫</b>
                  {openingReconciliation.assetAccumDiff !== 0 && (
                    <span className="ml-1 text-rose-700 font-bold">
                      (Lệch {openingReconciliation.assetAccumDiff > 0 ? '+' : ''}{formatVND(openingReconciliation.assetAccumDiff)} ₫)
                    </span>
                  )}
                </span>
                <span>
                  Giá trị còn lại: Sổ TSCĐ <b>{formatVND(openingReconciliation.bookAssetNet)} ₫</b> vs ĐK{' '}
                  <b>{formatVND(openingReconciliation.obAssetNet)} ₫</b>
                </span>
              </div>
            </div>
          </div>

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
                  <th className="p-3 text-right">Nguyên Giá (211/213)</th>
                  <th className="p-3 text-right">Khấu Hao / Tháng</th>
                  <th className="p-3 text-right">Hao Mòn Lũy Kế (214)</th>
                  <th className="p-3 text-right">Giá Trị Còn Lại</th>
                  {canManageAssets && <th className="p-3 text-right">Thao Tác</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {fixedAssets.length === 0 ? (
                  <tr>
                    <td colSpan={canManageAssets ? 7 : 6} className="py-10 text-center text-slate-400">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <i className="ph ph-buildings text-2xl text-slate-300"></i>
                        <span className="font-semibold text-slate-600">Chưa có tài sản cố định nào trong danh mục</span>
                      </div>
                    </td>
                  </tr>
                ) : (
                  <>
                    {fixedAssets.map((a) => {
                      const cost = Number(a.original_cost || 0);
                      const accum = Math.min(cost, Math.max(0, Number(a.accumulated_depreciation || 0)));
                      const netBook = a.status === 'FULLY_DEPRECIATED' ? 0 : Math.max(0, cost - accum);
                      const isFullyDep = (cost > 0 && netBook <= 0) || a.status === 'FULLY_DEPRECIATED';
                      const baseMonthly = Math.round(cost / Math.max(1, Number(a.useful_months || a.useful_life_months || 1)));
                      const monthlyDep = isFullyDep ? 0 : Math.min(netBook, baseMonthly);
                      const accLabel =
                        String(a.account_code || '').startsWith('213') || /vô hình|vo hinh|213|phần mềm/i.test(a.asset_name || '')
                          ? 'TK 213'
                          : 'TK 211';
                      return (
                        <tr key={a.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="p-3">
                            <div className="font-bold text-slate-900 flex items-center gap-1.5 flex-wrap">
                              <span>{a.asset_code} • {a.asset_name}</span>
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-100 text-slate-600">
                                {accLabel}
                              </span>
                              {isFullyDep && (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-200 text-slate-700">
                                  Đã KH hết
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Ngày đưa vào SD: {a.put_in_use_date} • Thời gian KH: {a.useful_months || a.useful_life_months} tháng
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
                          <td className="p-3 text-right tabular-nums font-bold text-slate-900">{formatVND(cost)} ₫</td>
                          <td className={`p-3 text-right tabular-nums font-semibold ${isFullyDep ? 'text-slate-400' : 'text-teal-700'}`}>
                            {formatVND(monthlyDep)} ₫/tháng
                          </td>
                          <td className="p-3 text-right tabular-nums font-mono text-slate-600">
                            {formatVND(accum)} ₫
                          </td>
                          <td className={`p-3 text-right tabular-nums font-mono font-bold ${isFullyDep ? 'text-slate-400' : 'text-slate-900'}`}>
                            {formatVND(netBook)} ₫
                          </td>
                          {canManageAssets && (
                            <td className="p-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                {!isFullyDep && (
                                  <button
                                    type="button"
                                    onClick={() => handleMarkAssetFullyDepreciated(a)}
                                    className="px-2 py-1 rounded border border-slate-200 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                                    title="Đánh dấu TSCĐ đã khấu hao hết (Còn lại 0 đ)"
                                  >
                                    Đã KH hết
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditingRecord({
                                      kind: 'TSCD',
                                      id: a.id,
                                      code: a.asset_code,
                                      name: a.asset_name,
                                      original_cost: cost,
                                      accumulated: accum,
                                      months: Number(a.useful_months || a.useful_life_months || 36),
                                    })
                                  }
                                  className="px-2 py-1 rounded border border-slate-200 text-[11px] font-semibold text-teal-700 hover:bg-teal-50 cursor-pointer"
                                >
                                  Sửa
                                </button>
                              </div>
                            </td>
                          )}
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
                        {formatVND(
                          fixedAssets.reduce((s, a) => {
                            const cost = Number(a.original_cost || 0);
                            const accum = Math.min(cost, Math.max(0, Number(a.accumulated_depreciation || 0)));
                            const net = a.status === 'FULLY_DEPRECIATED' ? 0 : Math.max(0, cost - accum);
                            if (net <= 0) return s;
                            return s + Math.min(net, Math.round(cost / Math.max(1, Number(a.useful_months || a.useful_life_months || 1))));
                          }, 0)
                        )} ₫/tháng
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-slate-700">
                        {formatVND(fixedAssets.reduce((s, a) => s + Number(a.accumulated_depreciation || 0), 0))} ₫
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-slate-900 text-sm">
                        {formatVND(
                          fixedAssets.reduce(
                            (s, a) =>
                              s +
                              (a.status === 'FULLY_DEPRECIATED'
                                ? 0
                                : Math.max(0, Number(a.original_cost || 0) - Number(a.accumulated_depreciation || 0))),
                            0
                          )
                        )} ₫
                      </td>
                      {canManageAssets && <td className="p-3" />}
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
        <div className="space-y-4">
          {/* Thanh đối chiếu tự động Sổ CCDC (TK 242) vs Số dư Đầu kỳ TK 242 */}
          <div
            className={`p-4 rounded-[var(--radius-md)] border text-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
              !openingReconciliation.hasOpeningData
                ? 'bg-slate-50 border-slate-200 text-slate-700'
                : openingReconciliation.ccdcDiff === 0
                ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                : 'bg-amber-50/80 border-amber-200 text-amber-950'
            }`}
          >
            <div className="space-y-1">
              <div className="font-bold flex items-center gap-1.5">
                <i
                  className={`ph text-base ${
                    !openingReconciliation.hasOpeningData
                      ? 'ph-info text-slate-500'
                      : openingReconciliation.ccdcDiff === 0
                      ? 'ph-check-circle text-emerald-600'
                      : 'ph-warning-circle text-amber-600'
                  }`}
                />
                <span>
                  {!openingReconciliation.hasOpeningData
                    ? 'Đối chiếu Số dư Đầu kỳ TK 242 (Chưa nạp Số dư ĐK)'
                    : openingReconciliation.ccdcDiff === 0
                    ? '✓ Sổ CCDC & Chi phí trả trước KHỚP 100% với Số dư Đầu kỳ TK 242'
                    : '⚠ Sổ CCDC đang LỆCH với Số dư Đầu kỳ TK 242 (nếu CCDC đã phân bổ hết, bấm "Đã PB hết" bên dưới)'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px]">
                <span>
                  Giá trị còn lại Sổ CCDC: <b>{formatVND(openingReconciliation.bookCcdcRemaining)} ₫</b>
                </span>
                <span>
                  Dư Nợ Đầu kỳ TK 242: <b>{formatVND(openingReconciliation.ob242)} ₫</b>
                </span>
                {openingReconciliation.ccdcDiff !== 0 && (
                  <span className="text-rose-700 font-bold">
                    Chênh lệch: {openingReconciliation.ccdcDiff > 0 ? '+' : ''}{formatVND(openingReconciliation.ccdcDiff)} ₫
                  </span>
                )}
              </div>
            </div>
          </div>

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
                  {canManageAssets && <th className="p-3 text-right">Thao Tác</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {ccdcTools.length === 0 ? (
                  <tr>
                    <td colSpan={canManageAssets ? 7 : 6} className="py-10 text-center text-slate-400">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <i className="ph ph-wrench text-2xl text-slate-300"></i>
                        <span className="font-semibold text-slate-600">Chưa có công cụ dụng cụ nào trong danh mục</span>
                      </div>
                    </td>
                  </tr>
                ) : (
                  <>
                    {ccdcTools.map((c) => {
                      const totalVal = Number(c.total_value ?? c.original_cost ?? 0);
                      const totalMonths = Math.max(1, Number(c.total_months ?? c.useful_months ?? c.allocation_months ?? 12));
                      const allocatedVal = Math.min(
                        totalVal,
                        Math.max(0, Number(c.allocated_amount ?? c.allocated_value ?? c.opening_accumulated ?? 0))
                      );
                      const remainingVal = c.status === 'FULLY_ALLOCATED' ? 0 : Math.max(0, totalVal - allocatedVal);
                      const isFullyAllocated = (totalVal > 0 && remainingVal <= 0) || c.status === 'FULLY_ALLOCATED';
                      const baseMonthly = Math.round(totalVal / totalMonths);
                      const monthlyAlloc = isFullyAllocated ? 0 : Math.min(remainingVal, baseMonthly);
                      const allocMonths = isFullyAllocated
                        ? totalMonths
                        : Math.min(totalMonths, Math.round(allocatedVal / Math.max(1, baseMonthly)));

                      return (
                        <tr key={c.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="p-3 font-bold text-slate-900">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span>{c.tool_code} • {c.tool_name}</span>
                              {isFullyAllocated && (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-200 text-slate-700">
                                  Đã phân bổ hết
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="p-3 font-semibold text-slate-700">{c.station_code}</td>
                          <td className="p-3 text-right tabular-nums font-bold text-slate-900">{formatVND(totalVal)} ₫</td>
                          <td className="p-3 text-center tabular-nums font-mono">
                            {allocMonths} / {totalMonths} kỳ
                          </td>
                          <td className={`p-3 text-right tabular-nums font-semibold ${isFullyAllocated ? 'text-slate-400' : 'text-teal-700'}`}>
                            {formatVND(monthlyAlloc)} ₫/tháng
                          </td>
                          <td className={`p-3 text-right tabular-nums font-bold ${isFullyAllocated ? 'text-slate-400' : 'text-emerald-700'}`}>
                            {formatVND(remainingVal)} ₫
                          </td>
                          {canManageAssets && (
                            <td className="p-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                {!isFullyAllocated && (
                                  <button
                                    type="button"
                                    onClick={() => handleMarkCcdcFullyAllocated(c)}
                                    className="px-2 py-1 rounded border border-amber-300 bg-amber-50 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 cursor-pointer"
                                    title="Chốt đã phân bổ hết (Còn lại = 0 đ, ngừng trích tháng)"
                                  >
                                    Đã PB hết
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditingRecord({
                                      kind: 'CCDC',
                                      id: c.id,
                                      code: c.tool_code,
                                      name: c.tool_name,
                                      original_cost: totalVal,
                                      accumulated: isFullyAllocated ? totalVal : allocatedVal,
                                      months: totalMonths,
                                    })
                                  }
                                  className="px-2 py-1 rounded border border-slate-200 text-[11px] font-semibold text-teal-700 hover:bg-teal-50 cursor-pointer"
                                >
                                  Sửa
                                </button>
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                    <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                      <td colSpan={2} className="p-3  tracking-wider text-xs">
                        TỔNG CỘNG CCDC & CHI PHÍ TRẢ TRƯỚC ({ccdcTools.length} MỤC)
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                        {formatVND(ccdcTools.reduce((s, c) => s + Number(c.total_value ?? c.original_cost ?? 0), 0))} ₫
                      </td>
                      <td className="p-3 text-center tabular-nums text-xs text-slate-500 font-normal">
                        Theo dõi phân bổ
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-teal-900">
                        {formatVND(
                          ccdcTools.reduce((s, c) => {
                            const totalVal = Number(c.total_value ?? c.original_cost ?? 0);
                            const totalMonths = Math.max(1, Number(c.total_months ?? c.useful_months ?? c.allocation_months ?? 12));
                            const alloc = Math.min(totalVal, Math.max(0, Number(c.allocated_amount ?? c.allocated_value ?? c.opening_accumulated ?? 0)));
                            const rem = c.status === 'FULLY_ALLOCATED' ? 0 : Math.max(0, totalVal - alloc);
                            if (rem <= 0) return s;
                            return s + Math.min(rem, Math.round(totalVal / totalMonths));
                          }, 0)
                        )} ₫/tháng
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-emerald-800 text-sm">
                        {formatVND(openingReconciliation.bookCcdcRemaining)} ₫
                      </td>
                      {canManageAssets && <td className="p-3" />}
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modal chỉnh sửa nhanh TSCĐ / CCDC (cập nhật Supabase) */}
      {editingRecord && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-[var(--radius-md)] border border-slate-200 max-w-md w-full overflow-hidden shadow-lg">
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                Chỉnh sửa {editingRecord.kind === 'CCDC' ? 'CCDC (TK 242)' : 'TSCĐ (TK 211/213)'}: {editingRecord.code}
              </h3>
              <button
                type="button"
                disabled={isSavingRecord}
                onClick={() => setEditingRecord(null)}
                className="w-7 h-7 flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <i className="ph ph-x text-base" />
              </button>
            </div>
            <form onSubmit={handleSaveEditRecord} className="p-4 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Tên tài sản / CCDC</label>
                <input
                  type="text"
                  required
                  value={editingRecord.name}
                  onChange={(e) => setEditingRecord({ ...editingRecord, name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg font-semibold"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">
                    {editingRecord.kind === 'CCDC' ? 'Tổng giá trị (VNĐ)' : 'Nguyên giá (VNĐ)'}
                  </label>
                  <CurrencyInput
                    value={editingRecord.original_cost}
                    onChange={(val) => setEditingRecord({ ...editingRecord, original_cost: val })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg font-bold"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">
                    {editingRecord.kind === 'CCDC' ? 'Số kỳ phân bổ (tháng)' : 'Thời gian KH (tháng)'}
                  </label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={editingRecord.months}
                    onChange={(e) => setEditingRecord({ ...editingRecord, months: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg font-bold text-center"
                  />
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-semibold text-slate-600">
                    {editingRecord.kind === 'CCDC' ? 'Giá trị đã phân bổ lũy kế (VNĐ)' : 'Hao mòn lũy kế (VNĐ)'}
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setEditingRecord((prev) => ({ ...prev, accumulated: prev.original_cost }))
                    }
                    className="text-[11px] font-semibold text-teal-700 hover:underline cursor-pointer"
                  >
                    Đặt bằng 100% (Đã KH/PB hết)
                  </button>
                </div>
                <CurrencyInput
                  value={editingRecord.accumulated}
                  onChange={(val) => setEditingRecord({ ...editingRecord, accumulated: val })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg font-bold"
                />
                <p className="mt-1 text-[11px] text-slate-500 font-mono">
                  Giá trị còn lại sau lưu:{' '}
                  <b>
                    {formatVND(
                      Math.max(0, Number(editingRecord.original_cost || 0) - Number(editingRecord.accumulated || 0))
                    )}{' '}
                    ₫
                  </b>
                </p>
              </div>
              <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={isSavingRecord}
                  onClick={() => setEditingRecord(null)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={isSavingRecord}
                  className="px-4 py-2 rounded-lg bg-[var(--teal)] text-white font-semibold hover:opacity-95 cursor-pointer"
                >
                  {isSavingRecord ? 'Đang lưu...' : 'Lưu Supabase'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
