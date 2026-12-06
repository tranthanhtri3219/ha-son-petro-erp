import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useData } from '../contexts/DataContext';
import { useAuth } from '../contexts/AuthContext';
import { getTodayVN } from '../utils/vnDate';
import CurrencyInput from '../components/CurrencyInput';
import ExcelImportExportBar from '../components/ExcelImportExportBar';

const formatVND = (num) => Number(num || 0).toLocaleString('vi-VN');

export default function ItemsCatalog() {
  const {
    itemsCatalog = [],
    addItemCatalog,
    updateItemCatalog,
    toggleItemCatalogStatus,
    systemConfig,
  } = useData();

  const { userProfile } = useAuth();
  const canManage = userProfile?.role_code === 'DIRECTOR' || userProfile?.role_code === 'ACCOUNTANT';

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedType, setSelectedType] = useState('ALL'); // ALL, HANG_HOA, VAT_TU, CCDC, DICH_VU
  const [statusFilter, setStatusFilter] = useState('ALL'); // ALL, ACTIVE, INACTIVE

  // Toast / Banner
  const [banner, setBanner] = useState('');

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState(null); // null = Add, item = Edit
  const [formError, setFormError] = useState('');

  const firstInputRef = useRef(null);

  // Default Form
  const initialFormState = {
    item_code: '',
    item_name: '',
    item_type: 'HANG_HOA',
    item_group: 'Xăng dầu thương mại',
    unit: 'Lít',
    conversion_unit: '',
    conversion_rate: 1,
    vat_rate: 'KKKNT',
    env_tax_per_unit: 2000,
    warehouse_account: '1561',
    revenue_account: '5111',
    expense_cogs_account: '632',
    costing_method: 'BQGQ',
    min_stock: 5000,
    is_active: true,
  };

  const [formData, setFormData] = useState(initialFormState);

  // Khi mở modal, tự động focus ô nhập đầu tiên
  useEffect(() => {
    if (isModalOpen) {
      setTimeout(() => {
        firstInputRef.current?.focus();
      }, 100);
    }
  }, [isModalOpen]);

  // Handler khi thay đổi item_type -> Tự động điền bộ tài khoản kế toán ngầm định
  const handleTypeChange = (newType) => {
    let defaults = {
      item_type: newType,
    };

    if (newType === 'HANG_HOA') {
      defaults = {
        ...defaults,
        item_group: 'Xăng dầu thương mại',
        unit: 'Lít',
        vat_rate: 'KKKNT',
        env_tax_per_unit: 2000,
        warehouse_account: '1561',
        revenue_account: '5111',
        expense_cogs_account: '632',
        costing_method: 'BQGQ',
        min_stock: 5000,
      };
    } else if (newType === 'VAT_TU') {
      defaults = {
        ...defaults,
        item_group: 'Vật tư trạm',
        unit: 'Cái',
        vat_rate: '10',
        env_tax_per_unit: 0,
        warehouse_account: '152',
        revenue_account: '',
        expense_cogs_account: '641',
        costing_method: 'BQGQ',
        min_stock: 10,
      };
    } else if (newType === 'CCDC') {
      defaults = {
        ...defaults,
        item_group: 'CCDC PCCC & An toàn',
        unit: 'Cái',
        vat_rate: '10',
        env_tax_per_unit: 0,
        warehouse_account: '153',
        revenue_account: '',
        expense_cogs_account: '242',
        costing_method: 'DICH_DANH',
        min_stock: 2,
      };
    } else if (newType === 'DICH_VU') {
      defaults = {
        ...defaults,
        item_group: 'Dịch vụ trạm',
        unit: 'Lần',
        vat_rate: '10',
        env_tax_per_unit: 0,
        warehouse_account: '',
        revenue_account: '',
        expense_cogs_account: '641',
        costing_method: 'DICH_DANH',
        min_stock: 0,
      };
    }

    setFormData((prev) => ({
      ...prev,
      ...defaults,
    }));
  };

  const handleOpenAddModal = () => {
    setEditingItem(null);
    setFormData(initialFormState);
    setFormError('');
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (item) => {
    setEditingItem(item);
    setFormData({
      item_code: item.item_code || '',
      item_name: item.item_name || '',
      item_type: item.item_type || 'HANG_HOA',
      item_group: item.item_group || '',
      unit: item.unit || '',
      conversion_unit: item.conversion_unit || '',
      conversion_rate: item.conversion_rate || 1,
      vat_rate: item.vat_rate || '10',
      env_tax_per_unit: item.env_tax_per_unit || 0,
      warehouse_account: item.warehouse_account || '',
      revenue_account: item.revenue_account || '',
      expense_cogs_account: item.expense_cogs_account || '',
      costing_method: item.costing_method || 'BQGQ',
      min_stock: item.min_stock || 0,
      is_active: item.is_active !== false,
    });
    setFormError('');
    setIsModalOpen(true);
  };

  const handleSubmitModal = async (e) => {
    e.preventDefault();
    setFormError('');

    if (!formData.item_code.trim()) {
      setFormError('Vui lòng nhập Mã VTHH');
      return;
    }
    if (!formData.item_name.trim()) {
      setFormError('Vui lòng nhập Tên Vật tư / Hàng hóa');
      return;
    }
    if (!formData.unit.trim()) {
      setFormError('Vui lòng nhập Đơn vị tính chính');
      return;
    }

    if (editingItem) {
      const res = await updateItemCatalog(editingItem.id, formData);
      if (!res?.success) {
        setFormError(res?.error || 'Lỗi khi cập nhật lên Supabase!');
        return;
      }
      setBanner(`✓ Đã cập nhật thành công mã VTHH [${formData.item_code.toUpperCase()}] và lưu Supabase!`);
    } else {
      const res = await addItemCatalog(formData);
      if (!res?.success) {
        setFormError(res?.error || 'Lỗi khi tạo mới trên Supabase!');
        return;
      }
      setBanner(`✓ Đã thêm mới thành công mã VTHH [${formData.item_code.toUpperCase()}] vào Supabase!`);
    }

    setIsModalOpen(false);
    setTimeout(() => setBanner(''), 5000);
  };

  const handleToggleStatus = async (item) => {
    const res = await toggleItemCatalogStatus(item.id);
    if (res?.success) {
      setBanner(
        `✓ Đã ${res.nextStatus ? 'kích hoạt lại' : 'ngừng theo dõi'} mã [${item.item_code}]!`
      );
      setTimeout(() => setBanner(''), 4000);
    }
  };

  // KPIs
  const stats = useMemo(() => {
    const safeList = Array.isArray(itemsCatalog) ? itemsCatalog : [];
    return {
      total: safeList.length,
      hangHoa: safeList.filter((i) => i.item_type === 'HANG_HOA').length,
      vatTu: safeList.filter((i) => i.item_type === 'VAT_TU').length,
      ccdc: safeList.filter((i) => i.item_type === 'CCDC').length,
      dichVu: safeList.filter((i) => i.item_type === 'DICH_VU').length,
      active: safeList.filter((i) => i.is_active !== false).length,
    };
  }, [itemsCatalog]);

  // Filtered List
  const filteredList = useMemo(() => {
    const safeList = Array.isArray(itemsCatalog) ? itemsCatalog : [];
    return safeList.filter((item) => {
      // Type Filter
      if (selectedType !== 'ALL' && item.item_type !== selectedType) {
        return false;
      }
      // Status Filter
      if (statusFilter === 'ACTIVE' && item.is_active === false) {
        return false;
      }
      if (statusFilter === 'INACTIVE' && item.is_active !== false) {
        return false;
      }
      // Search Query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const code = (item.item_code || '').toLowerCase();
        const name = (item.item_name || '').toLowerCase();
        const group = (item.item_group || '').toLowerCase();
        const unit = (item.unit || '').toLowerCase();
        return code.includes(q) || name.includes(q) || group.includes(q) || unit.includes(q);
      }
      return true;
    });
  }, [itemsCatalog, selectedType, statusFilter, searchQuery]);

  // Export CSV
  const handleExportCSV = () => {
    const headers = [
      'Mã VTHH',
      'Tên Vật tư Hàng hóa',
      'Tính chất',
      'Nhóm',
      'ĐVT',
      'ĐVT Quy đổi',
      'Tỷ lệ quy đổi',
      'Thuế GTGT',
      'Thuế BVMT (đ/lít)',
      'TK Kho',
      'TK Doanh thu',
      'TK Giá vốn / CP',
      'PP Tính giá',
      'Tồn tối thiểu',
      'Trạng thái',
    ];

    const rows = filteredList.map((i) => [
      `"${i.item_code}"`,
      `"${i.item_name}"`,
      `"${i.item_type}"`,
      `"${i.item_group || ''}"`,
      `"${i.unit}"`,
      `"${i.conversion_unit || ''}"`,
      i.conversion_rate || 1,
      `"${i.vat_rate || ''}"`,
      i.env_tax_per_unit || 0,
      `"${i.warehouse_account || ''}"`,
      `"${i.revenue_account || ''}"`,
      `"${i.expense_cogs_account || ''}"`,
      `"${i.costing_method || ''}"`,
      i.min_stock || 0,
      i.is_active !== false ? '"Đang dùng"' : '"Ngừng theo dõi"',
    ]);

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const companySlug = (systemConfig?.companyLegal?.shortName || 'PetroERP').replace(/\s+/g, '_');
    link.setAttribute('download', `DanhMuc_VTHH_${companySlug}_${getTodayVN()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Helper render badges
  const renderTypeBadge = (type) => {
    switch (type) {
      case 'HANG_HOA':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
            Hàng hóa (1561)
          </span>
        );
      case 'VAT_TU':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--teal)]"></span>
            Vật tư (152)
          </span>
        );
      case 'CCDC':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-purple-50 text-purple-700 border border-purple-200">
            <span className="w-1.5 h-1.5 rounded-full bg-purple-500"></span>
            CCDC (153/242)
          </span>
        );
      case 'DICH_VU':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span>
            Dịch vụ (CP)
          </span>
        );
      default:
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 text-slate-600">
            {type}
          </span>
        );
    }
  };

  return (
    <div className="space-y-4">
      {/* Toast Banner */}
      {banner && (
        <div className="p-3.5 rounded-[var(--radius-md)] bg-teal-50 border border-teal-200 text-xs font-bold text-teal-800 flex items-center justify-between animate-fadeIn">
          <div className="flex items-center gap-2">
            <i className="ph ph-check-circle text-lg text-teal-600"></i>
            <span>{banner}</span>
          </div>
          <button
            onClick={() => setBanner('')}
            className="text-teal-600 hover:text-teal-800 cursor-pointer"
          >
            <i className="ph ph-x"></i>
          </button>
        </div>
      )}

      {/* 1. Header tinh gọn xếp trên 1 hàng */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            Danh Mục VTHH
          </h1>
          <span className="text-xs text-slate-500 font-medium">
            ({stats.total} mã danh mục)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ExcelImportExportBar
            schemaKey="ITEMS"
            exportRows={(itemsCatalog || []).map((it) => ({
              item_code: it.item_code || it.code || '',
              item_name: it.item_name || it.name || '',
              item_type: it.item_type || 'HANG_HOA',
              item_group: it.item_group || '',
              unit: it.unit || 'Lít',
              vat_rate: it.vat_rate ?? '10',
              env_tax_per_unit: Number(it.env_tax_per_unit || 0),
              warehouse_account: it.warehouse_account || '1561',
              revenue_account: it.revenue_account || '5111',
              expense_cogs_account: it.expense_cogs_account || '632',
            }))}
            hideImport={!canManage}
            onImportRows={
              canManage
                ? async (validRows) => {
                    let createdCount = 0;
                    let updatedCount = 0;
                    const existingByCode = new Map(
                      (itemsCatalog || []).map((i) => [String(i.item_code || '').trim().toUpperCase(), i])
                    );
                    const failedRows = [];
                    for (const r of validRows) {
                      const code = String(r.item_code || '').trim().toUpperCase();
                      if (!code) continue;
                      const rawType = String(r.item_type || 'HANG_HOA').trim().toUpperCase();
                      const normType =
                        rawType === 'NHIEN_LIEU'
                          ? 'HANG_HOA'
                          : ['HANG_HOA', 'VAT_TU', 'CCDC', 'DICH_VU'].includes(rawType)
                            ? rawType
                            : 'HANG_HOA';
                      const rawWh = String(r.warehouse_account ?? '').trim();
                      const resolvedWh =
                        rawWh !== ''
                          ? rawWh
                          : normType === 'DICH_VU'
                            ? ''
                            : normType === 'CCDC'
                              ? '153'
                              : normType === 'VAT_TU'
                                ? '152'
                                : '1561';
                      const rawVat = String(r.vat_rate ?? '10').trim().toUpperCase();
                      const normalizedVat = rawVat === 'KKTNT' ? 'KKKNT' : rawVat;
                      const itemPayload = {
                        item_code: code,
                        item_name: r.item_name,
                        item_type: normType,
                        item_group:
                          r.item_group ||
                          (rawType === 'NHIEN_LIEU'
                            ? 'Xăng dầu thương mại'
                            : normType === 'DICH_VU'
                              ? 'Dịch vụ'
                              : 'Hàng hóa'),
                        unit: r.unit || 'Lít',
                        vat_rate: normalizedVat,
                        env_tax_per_unit: Number(r.env_tax_per_unit || 0),
                        warehouse_account: resolvedWh,
                        revenue_account: r.revenue_account || (normType === 'DICH_VU' ? '5113' : '5111'),
                        expense_cogs_account: r.expense_cogs_account || (normType === 'DICH_VU' ? '641' : '632'),
                        costing_method: 'BQGQ',
                        is_active: true,
                      };

                      const existing = existingByCode.get(code);
                      const res = existing
                        ? await updateItemCatalog?.(existing.id, itemPayload)
                        : await addItemCatalog?.(itemPayload);

                      if (res && res.success === false) {
                        failedRows.push(`${code}: ${res.error || 'Lỗi lưu DB'}`);
                        continue;
                      }
                      if (existing) {
                        updatedCount += 1;
                      } else {
                        createdCount += 1;
                        if (res?.item) existingByCode.set(code, res.item);
                      }
                    }
                    if (failedRows.length > 0) {
                      throw new Error(
                        `Đã lưu ${createdCount + updatedCount} mã lên Supabase. Lỗi ${failedRows.length} mã: ${failedRows.slice(0, 3).join(' | ')}`
                      );
                    }
                    const parts = [];
                    if (createdCount > 0) parts.push(`thêm mới ${createdCount} mã`);
                    if (updatedCount > 0) parts.push(`cập nhật đè ${updatedCount} mã đã có`);
                    parts.push('đã đồng bộ Supabase');
                    return {
                      importedCount: createdCount + updatedCount,
                      message: parts.join(', '),
                    };
                  }
                : null
            }
            onNotify={({ text }) => {
              setBanner(text);
              setTimeout(() => setBanner(''), 5500);
            }}
          />

          <button
            type="button"
            onClick={handleExportCSV}
            className="px-3 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-[var(--radius-md)] text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <i className="ph ph-file-csv text-emerald-600 text-base"></i> CSV
          </button>

          {canManage && (
            <button
              type="button"
              onClick={handleOpenAddModal}
              className="px-4 py-2 bg-[#0D9488] hover:bg-[#0F766E] text-white rounded-[var(--radius-md)] text-xs font-bold-teal-500/10 flex items-center gap-1.5 transition-all cursor-pointer"
            >
              <i className="ph ph-plus text-sm"></i> + Thêm mã VTHH
            </button>
          )}
        </div>
      </div>

      {/* 2. Bốn thẻ KPI chỉ số dạng .soft-card */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div
          onClick={() => setSelectedType(selectedType === 'HANG_HOA' ? 'ALL' : 'HANG_HOA')}
          className={`p-4 rounded-[var(--radius-lg)] bg-white border border-slate-100-slate-200/50 cursor-pointer transition-all hover:border-emerald-200 ${
            selectedType === 'HANG_HOA' ? 'ring-2 ring-emerald-500 bg-emerald-50/20' : ''
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-500  tracking-wider">
              1. Hàng hóa (1561)
            </span>
            <div className="w-8 h-8 rounded-[var(--radius-md)] bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <i className="ph ph-gas-pump text-base"></i>
            </div>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold tabular-nums text-slate-900">
              {stats.hangHoa}
            </span>
            <span className="text-xs text-slate-400 font-medium">mặt hàng</span>
          </div>
          <p className="text-[11px] text-slate-400 mt-1">Xăng RON95, E5, DO, Dầu nhớt</p>
        </div>

        <div
          onClick={() => setSelectedType(selectedType === 'VAT_TU' ? 'ALL' : 'VAT_TU')}
          className={`p-4 rounded-[var(--radius-lg)] bg-white border border-slate-100-slate-200/50 cursor-pointer transition-all hover:border-[var(--teal)]/30 ${
            selectedType === 'VAT_TU' ? 'ring-2 focus:border-[var(--teal)] bg-[var(--teal-soft)]' : ''
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-500  tracking-wider">
              2. Vật tư (152)
            </span>
            <div className="w-8 h-8 rounded-[var(--radius-md)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center">
              <i className="ph ph-drop text-base"></i>
            </div>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold tabular-nums text-slate-900">
              {stats.vatTu}
            </span>
            <span className="text-xs text-slate-400 font-medium">vật tư phụ</span>
          </div>
          <p className="text-[11px] text-slate-400 mt-1">Giấy in K80, cò bơm, dây bơm, chì</p>
        </div>

        <div
          onClick={() => setSelectedType(selectedType === 'CCDC' ? 'ALL' : 'CCDC')}
          className={`p-4 rounded-[var(--radius-lg)] bg-white border border-slate-100-slate-200/50 cursor-pointer transition-all hover:border-purple-200 ${
            selectedType === 'CCDC' ? 'ring-2 ring-purple-500 bg-purple-50/20' : ''
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-500  tracking-wider">
              3. CCDC (153/242)
            </span>
            <div className="w-8 h-8 rounded-[var(--radius-md)] bg-purple-50 text-purple-600 flex items-center justify-center">
              <i className="ph ph-wrench text-base"></i>
            </div>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold tabular-nums text-slate-900">
              {stats.ccdc}
            </span>
            <span className="text-xs text-slate-400 font-medium">dụng cụ</span>
          </div>
          <p className="text-[11px] text-slate-400 mt-1">Bình PCCC, bình đong, máy POS</p>
        </div>

        <div
          onClick={() => setSelectedType(selectedType === 'DICH_VU' ? 'ALL' : 'DICH_VU')}
          className={`p-4 rounded-[var(--radius-lg)] bg-white border border-slate-100-slate-200/50 cursor-pointer transition-all hover:border-amber-200 ${
            selectedType === 'DICH_VU' ? 'ring-2 ring-amber-500 bg-amber-50/20' : ''
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-500  tracking-wider">
              4. Dịch vụ (Không kho)
            </span>
            <div className="w-8 h-8 rounded-[var(--radius-md)] bg-amber-50 text-amber-600 flex items-center justify-center">
              <i className="ph ph-receipt text-base"></i>
            </div>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold tabular-nums text-slate-900">
              {stats.dichVu}
            </span>
            <span className="text-xs text-slate-400 font-medium">dịch vụ</span>
          </div>
          <p className="text-[11px] text-slate-400 mt-1">Kiểm định, chống sét, bảo hiểm, thuê</p>
        </div>
      </div>

      {/* 3. Thanh công cụ lọc & tìm kiếm */}
      <div className="p-3 bg-white rounded-[var(--radius-lg)] border border-slate-100-slate-200/40 flex flex-col md:flex-row md:items-center justify-between gap-3">
        {/* Lọc nhanh theo Loại (Segmented pills) */}
        <div className="flex flex-wrap items-center gap-1 bg-slate-50 p-1 rounded-[var(--radius-md)] border border-slate-100">
          {[
            { id: 'ALL', label: `Tất cả (${stats.total})` },
            { id: 'HANG_HOA', label: `Hàng hóa (${stats.hangHoa})` },
            { id: 'VAT_TU', label: `Vật tư (${stats.vatTu})` },
            { id: 'CCDC', label: `CCDC (${stats.ccdc})` },
            { id: 'DICH_VU', label: `Dịch vụ (${stats.dichVu})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSelectedType(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                selectedType === tab.id
                  ? 'bg-white text-slate-900 font-bold border border-slate-200/60'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/60'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Ô Tìm kiếm & Bộ lọc trạng thái */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1 sm:flex-initial">
            <i className="ph ph-magnifying-glass absolute left-3 top-2.5 text-slate-400 text-sm"></i>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Tìm mã, tên, nhóm VTHH..."
              className="w-full pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-200/80 rounded-[var(--radius-md)] text-xs font-medium focus:bg-white focus:outline-none focus:ring-1 focus:ring-teal-500"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-1.5 bg-slate-50 border border-slate-200/80 rounded-[var(--radius-md)] text-xs font-semibold text-slate-700 focus:bg-white focus:outline-none"
          >
            <option value="ALL">Toàn bộ trạng thái</option>
            <option value="ACTIVE">Đang dùng ({stats.active})</option>
            <option value="INACTIVE">Ngừng theo dõi ({stats.total - stats.active})</option>
          </select>
        </div>
      </div>

      {/* 4. Bảng danh sách VTHH chuẩn kế toán không viền dọc */}
      <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100-slate-200/50 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200/80">
                <th className="py-3 px-4">Mã VTHH</th>
                <th className="py-3 px-4">Tên Vật tư / Hàng hóa</th>
                <th className="py-3 px-3">Tính chất</th>
                <th className="py-3 px-3">ĐVT Chính & Quy đổi</th>
                <th className="py-3 px-3 text-right">Thuế GTGT / BVMT</th>
                <th className="py-3 px-3">Định khoản ngầm định (TT99)</th>
                <th className="py-3 px-3 text-center">PP Tính giá</th>
                <th className="py-3 px-3 text-center">Trạng thái</th>
                {canManage && <th className="py-3 px-4 text-right">Thao tác</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredList.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 9 : 8} className="py-12 text-center text-slate-400">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <i className="ph ph-package text-3xl text-slate-300"></i>
                      <span className="font-semibold text-slate-600">
                        Không tìm thấy mặt hàng nào phù hợp với bộ lọc
                      </span>
                      <p className="text-[11px] text-slate-400">
                        Thử điều chỉnh từ khóa tìm kiếm hoặc chọn nhóm khác
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredList.map((item) => (
                  <tr
                    key={item.id}
                    className={`hover:bg-slate-50/70 transition-colors ${
                      item.is_active === false ? 'opacity-60 bg-slate-50/30' : ''
                    }`}
                  >
                    {/* Mã VTHH */}
                    <td className="py-3.5 px-4 font-mono font-bold text-slate-900 whitespace-nowrap">
                      {item.item_code}
                    </td>

                    {/* Tên & Nhóm */}
                    <td className="py-3.5 px-4">
                      <div className="font-semibold text-slate-900">{item.item_name}</div>
                      <div className="text-[11px] text-slate-400 flex items-center gap-2 mt-0.5">
                        <span>Nhóm: {item.item_group || 'Chung'}</span>
                        {item.min_stock > 0 && (
                          <span className="text-slate-400">• Tồn min: {item.min_stock} {item.unit}</span>
                        )}
                      </div>
                    </td>

                    {/* Tính chất */}
                    <td className="py-3.5 px-3 whitespace-nowrap">
                      {renderTypeBadge(item.item_type)}
                    </td>

                    {/* ĐVT & Quy đổi */}
                    <td className="py-3.5 px-3 whitespace-nowrap">
                      <div className="font-bold text-slate-800">{item.unit}</div>
                      {item.conversion_unit && item.conversion_rate > 1 && (
                        <div className="text-[11px] text-teal-700 bg-teal-50 px-1.5 py-0.5 rounded w-fit mt-0.5 font-medium border border-teal-100">
                          1 {item.conversion_unit} = {item.conversion_rate} {item.unit}
                        </div>
                      )}
                    </td>

                    {/* Thuế GTGT & BVMT */}
                    <td className="py-3.5 px-3 text-right whitespace-nowrap tabular-nums">
                      <div className="font-semibold text-slate-800">
                        {item.vat_rate === 'KKKNT' ? (
                          <span className="text-teal-700 font-bold">KKKNT</span>
                        ) : (
                          <span>{item.vat_rate}%</span>
                        )}
                      </div>
                      {item.env_tax_per_unit > 0 && (
                        <div className="text-[11px] text-amber-700 font-medium mt-0.5">
                          BVMT: {formatVND(item.env_tax_per_unit)}đ/{item.unit}
                        </div>
                      )}
                    </td>

                    {/* Định khoản ngầm định */}
                    <td className="py-3.5 px-3 whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-slate-50 border border-slate-200/70 font-mono text-[11px] font-medium text-slate-700">
                        <span title="Tài khoản Kho">
                          Kho: <b className="text-teal-700">{item.warehouse_account || '—'}</b>
                        </span>
                        <span className="text-slate-300">•</span>
                        <span title="Tài khoản Giá vốn / Chi phí">
                          GV: <b className="text-[var(--teal)]">{item.expense_cogs_account || '—'}</b>
                        </span>
                        <span className="text-slate-300">•</span>
                        <span title="Tài khoản Doanh thu">
                          DT: <b className="text-emerald-700">{item.revenue_account || '—'}</b>
                        </span>
                      </div>
                    </td>

                    {/* PP tính giá */}
                    <td className="py-3.5 px-3 text-center whitespace-nowrap font-medium text-slate-600">
                      {item.costing_method === 'BQGQ' && 'Bình quân gia quyền'}
                      {item.costing_method === 'FIFO' && 'Nhập trước xuất trước (FIFO)'}
                      {item.costing_method === 'DICH_DANH' && 'Đích danh'}
                      {!['BQGQ', 'FIFO', 'DICH_DANH'].includes(item.costing_method) && (item.costing_method || 'BQGQ')}
                    </td>

                    {/* Trạng thái */}
                    <td className="py-3.5 px-3 text-center whitespace-nowrap">
                      {item.is_active !== false ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-green-50 text-green-700 border border-green-200">
                          <span className="w-1.5 h-1.5 rounded-full bg-green-500"></span>
                          Đang dùng
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-semibold bg-slate-100 text-slate-500 border border-slate-200">
                          Ngừng theo dõi
                        </span>
                      )}
                    </td>

                    {/* Thao tác */}
                    {canManage && (
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleOpenEditModal(item)}
                            className="p-1.5 text-slate-500 hover:text-teal-700 hover:bg-teal-50 rounded-lg transition-colors cursor-pointer"
                            title="Chỉnh sửa thông tin VTHH"
                          >
                            <i className="ph ph-pencil-simple text-sm"></i>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleStatus(item)}
                            className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                              item.is_active !== false
                                ? 'text-slate-400 hover:text-amber-600 hover:bg-amber-50'
                                : 'text-slate-400 hover:text-green-600 hover:bg-green-50'
                            }`}
                            title={item.is_active !== false ? 'Khóa ngừng theo dõi' : 'Mở kích hoạt lại'}
                          >
                            <i
                              className={`ph ${
                                item.is_active !== false
                                  ? 'ph-lock-simple text-sm'
                                  : 'ph-lock-simple-open text-sm text-green-600'
                              }`}
                            ></i>
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* =========================================================================
          MODAL THÊM / SỬA MÃ VẬT TƯ, HÀNG HÓA & CCDC
          ========================================================================= */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 animate-fadeIn">
          <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100 w-full max-w-3xl overflow-hidden max-h-[92vh] flex flex-col">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50 shrink-0">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-[var(--radius-md)] bg-teal-50 text-teal-700 flex items-center justify-center">
                  <i className="ph ph-package text-base"></i>
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 text-sm">
                    {editingItem ? 'Hiệu Chỉnh Mã VTHH' : 'Thêm Mới Mã Vật Tư, Hàng Hóa & CCDC'}
                  </h3>
                  <span className="text-[11px] text-slate-500">
                    Chuẩn tài khoản Thông tư 99/2025/TT-BTC
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <i className="ph ph-x text-base"></i>
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleSubmitModal} className="overflow-y-auto flex-1 p-6 space-y-6 text-xs">
              {formError && (
                <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-[var(--radius-md)] font-semibold flex items-center gap-2">
                  <i className="ph ph-warning-circle text-base"></i>
                  <span>{formError}</span>
                </div>
              )}

              {/* KHU VỰC 1: THÔNG TIN CHUNG & ĐƠN VỊ TÍNH QUY ĐỔI */}
              <div className="space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <h4 className="font-bold text-slate-900 text-xs  tracking-wider flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-teal-500"></span>
                    1. Thông tin chung & Đơn vị tính
                  </h4>
                  <span className="text-[11px] text-slate-400 italic">
                    (*) Trường bắt buộc
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  {/* Mã VTHH */}
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Mã VTHH (Tự viết hoa) *
                    </label>
                    <input
                      ref={firstInputRef}
                      type="text"
                      required
                      placeholder="VD: XANG-A95, VT-COBOM..."
                      value={formData.item_code}
                      onChange={(e) =>
                        setFormData({ ...formData, item_code: e.target.value.toUpperCase() })
                      }
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-slate-900 focus:bg-white focus:outline-none focus:ring-1 focus:ring-teal-500"
                    />
                  </div>

                  {/* Tên VTHH */}
                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-700 mb-1">
                      Tên Vật tư / Hàng hóa / Dịch vụ *
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="VD: Xăng RON 95-III, Giấy in nhiệt K80..."
                      value={formData.item_name}
                      onChange={(e) => setFormData({ ...formData, item_name: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-semibold text-slate-900 focus:bg-white focus:outline-none focus:ring-1 focus:ring-teal-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  {/* Tính chất */}
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Tính chất (Tự gợi ý định khoản) *
                    </label>
                    <select
                      value={formData.item_type}
                      onChange={(e) => handleTypeChange(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold text-slate-900 focus:bg-white focus:outline-none"
                    >
                      <option value="HANG_HOA">Hàng hóa (Kho 1561 / GV 632 / DT 5111)</option>
                      <option value="VAT_TU">Vật tư trạm (Kho 152 / Chi phí 641)</option>
                      <option value="CCDC">Công cụ dụng cụ (Kho 153 / PB 242)</option>
                      <option value="DICH_VU">Dịch vụ (Không kho / Chi phí 641/642)</option>
                    </select>
                  </div>

                  {/* Nhóm VTHH */}
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Nhóm VTHH
                    </label>
                    <input
                      type="text"
                      placeholder="VD: Xăng dầu, Dầu nhớt, PCCC..."
                      value={formData.item_group}
                      onChange={(e) => setFormData({ ...formData, item_group: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-slate-800 focus:bg-white focus:outline-none"
                    />
                  </div>

                  {/* ĐVT chính */}
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Đơn vị tính chính *
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="VD: Lít, Chai, Can, Cái, Bình..."
                      value={formData.unit}
                      onChange={(e) => setFormData({ ...formData, unit: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold text-slate-900 focus:bg-white focus:outline-none"
                    />
                  </div>
                </div>

                {/* Quy đổi & Tồn min */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 bg-slate-50/60 p-3.5 rounded-[var(--radius-md)] border border-slate-100">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      ĐVT Quy đổi (Tùy chọn)
                    </label>
                    <input
                      type="text"
                      placeholder="VD: Thùng, Hộp, Cuộn..."
                      value={formData.conversion_unit}
                      onChange={(e) => setFormData({ ...formData, conversion_unit: e.target.value })}
                      className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Tỷ lệ quy đổi (1 ĐVT quy đổi = ... ĐVT chính)
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={formData.conversion_rate}
                      onChange={(e) =>
                        setFormData({ ...formData, conversion_rate: Number(e.target.value) || 1 })
                      }
                      className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg font-bold text-right text-slate-900 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Tồn kho tối thiểu cảnh báo
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={formData.min_stock}
                      onChange={(e) =>
                        setFormData({ ...formData, min_stock: Number(e.target.value) || 0 })
                      }
                      className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg font-bold text-right text-slate-900 focus:outline-none"
                    />
                  </div>
                </div>

                {/* Thuế GTGT & Thuế BVMT */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Thuế suất GTGT
                    </label>
                    <select
                      value={formData.vat_rate}
                      onChange={(e) => setFormData({ ...formData, vat_rate: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-semibold text-slate-900 focus:bg-white focus:outline-none"
                    >
                      <option value="KKKNT">Không kê khai nộp thuế (KKKNT - Xăng dầu xuất trụ)</option>
                      <option value="10">Thuế suất 10% (Nhớt, vật tư, CCDC, dịch vụ)</option>
                      <option value="8">Thuế suất 8% (Chính sách giảm thuế GTGT)</option>
                      <option value="0">Thuế suất 0% (Hàng xuất khẩu)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Thuế BVMT (đồng / ĐVT chính)
                    </label>
                    <CurrencyInput
                      min={0}
                      suffix="₫"
                      placeholder="2.000 (Xăng) / 1.000 (Dầu) / 0"
                      value={formData.env_tax_per_unit}
                      onChange={(val) =>
                        setFormData({ ...formData, env_tax_per_unit: val })
                      }
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold text-slate-900 focus:bg-white focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* KHU VỰC 2: THIẾT LẬP HẠCH TOÁN NGẦM ĐỊNH (CHUẨN KẾ TOÁN TT99) */}
              <div className="space-y-4 pt-3 border-t border-slate-100">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <h4 className="font-bold text-slate-900 text-xs  tracking-wider flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-[var(--teal)]"></span>
                    2. Thiết lập hạch toán ngầm định (Chuẩn Thông Tư 99/2025/TT-BTC)
                  </h4>
                  <span className="text-[11px] text-teal-700 font-medium">
                    Hệ thống tự động điền theo tính chất
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                  {/* TK Kho */}
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Tài khoản Kho
                    </label>
                    <select
                      value={formData.warehouse_account}
                      onChange={(e) => setFormData({ ...formData, warehouse_account: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold font-mono text-teal-800 focus:bg-white focus:outline-none"
                    >
                      <option value="">(Không theo dõi kho)</option>
                      <option value="1561">1561 - Hàng hóa xăng dầu</option>
                      <option value="1562">1562 - Hàng hóa dầu nhớt</option>
                      <option value="152">152 - Nguyên liệu, vật liệu phụ</option>
                      <option value="153">153 - Công cụ, dụng cụ</option>
                    </select>
                  </div>

                  {/* TK Doanh thu */}
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Tài khoản Doanh thu
                    </label>
                    <select
                      value={formData.revenue_account}
                      onChange={(e) => setFormData({ ...formData, revenue_account: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold font-mono text-emerald-800 focus:bg-white focus:outline-none"
                    >
                      <option value="">(Không áp dụng)</option>
                      <option value="5111">5111 - Doanh thu bán hàng</option>
                      <option value="5112">5112 - Doanh thu dịch vụ</option>
                      <option value="515">515 - Doanh thu tài chính</option>
                    </select>
                  </div>

                  {/* TK Giá vốn / Chi phí */}
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      TK Giá vốn / Chi phí
                    </label>
                    <select
                      value={formData.expense_cogs_account}
                      onChange={(e) => setFormData({ ...formData, expense_cogs_account: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold font-mono text-[var(--teal)] focus:bg-white focus:outline-none"
                    >
                      <option value="632">632 - Giá vốn hàng bán</option>
                      <option value="242">242 - CP trả trước / CCDC PB</option>
                      <option value="641">641 - Chi phí bán hàng tại trạm</option>
                      <option value="642">642 - Chi phí QLDN khối VP</option>
                    </select>
                  </div>

                  {/* PP tính giá xuất kho */}
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      PP tính giá xuất kho
                    </label>
                    <select
                      value={formData.costing_method}
                      onChange={(e) => setFormData({ ...formData, costing_method: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold text-slate-900 focus:bg-white focus:outline-none"
                    >
                      <option value="BQGQ">Bình quân gia quyền (BQGQ)</option>
                      <option value="FIFO">Nhập trước xuất trước (FIFO)</option>
                      <option value="DICH_DANH">Đích danh theo lô</option>
                    </select>
                  </div>
                </div>

                <div className="p-3 bg-[var(--teal-soft)] rounded-[var(--radius-md)] border border-[var(--teal)]/30 flex items-start gap-2.5">
                  <i className="ph ph-info text-base text-[var(--teal)] mt-0.5"></i>
                  <p className="text-[11px] text-[var(--teal)] leading-relaxed">
                    <b>Cơ chế liên thông TT99:</b> Khi kế toán đọc file hóa đơn điện tử XML hoặc tạo chứng từ chi phí, hệ thống sẽ ưu tiên lấy bộ định khoản ngầm định trên để tự động sinh bút toán Nợ/Có mà không cần gõ lại thủ công.
                  </p>
                </div>
              </div>

              {/* Modal Footer */}
              <div className="pt-4 border-t border-slate-100 flex items-center justify-between">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={formData.is_active}
                    onChange={(e) => setFormData({ ...formData, is_active: e.target.checked })}
                    className="w-4 h-4 rounded text-teal-600 focus:ring-teal-500"
                  />
                  <span className="font-semibold text-slate-700">Đang kích hoạt sử dụng</span>
                </label>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsModalOpen(false)}
                    className="px-4 py-2 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-[var(--radius-md)] font-semibold cursor-pointer"
                  >
                    Hủy bỏ
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 bg-[#0D9488] hover:bg-[#0F766E] text-white rounded-[var(--radius-md)] font-bold-teal-500/10 cursor-pointer"
                  >
                    {editingItem ? 'Lưu Thay Đổi' : 'Thêm Mã VTHH'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
