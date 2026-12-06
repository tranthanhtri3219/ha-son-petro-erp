import React, { useState, useMemo } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import CurrencyInput from '../components/CurrencyInput';
import {
  Badge,
  Button,
  DataTableShell,
  EmptyState,
  FieldInput,
  SortArrow,
} from '../components/ui/IndustrialUI';
import { formatMaskedField } from '../utils/piiMasking';
import { filterByStationScope, getAllowedStations } from '../utils/appSafetyGuards';
import ExcelImportExportBar from '../components/ExcelImportExportBar';
import {
  normalizeTaxCodeDisplay,
  normalizeTaxCodeKey,
  isValidTaxCodeForPartnerCode,
  resolveCanonicalPartnerCode,
} from '../utils/partnerCodeNormalizer';

const formatMoney = (num) => {
  if (num === null || num === undefined || Number.isNaN(Number(num))) return 'Chưa có dữ liệu';
  return `${Math.round(Number(num)).toLocaleString('vi-VN')} ₫`;
};

const formatLiters = (num) => {
  if (num === null || num === undefined || Number.isNaN(Number(num))) return 'Chưa có dữ liệu';
  return `${Number(num).toLocaleString('vi-VN')} L`;
};

const normalizePlate = (str) => String(str || '').trim().toUpperCase().replace(/\s+/g, '');

export default function CustomerDirectory({ searchQuery = '' }) {
  const { userProfile } = useAuth();
  const {
    creditCustomers = [],
    partners = [],
    stations = [],
    createCreditCustomer,
    updateCreditCustomer,
    deleteCreditCustomer,
    migrateAllPartnerCodesToTaxCode,
    logAuditEvent,
  } = useData();

  const roleCode = String(userProfile?.role_code || 'GUEST').toUpperCase();
  const canEdit = ['DIRECTOR', 'ACCOUNTANT', 'SALES'].includes(roleCode);
  const canViewSuppliers = ['DIRECTOR', 'ACCOUNTANT'].includes(roleCode);
  const canRevealPii = ['DIRECTOR', 'ACCOUNTANT', 'SALES'].includes(roleCode);

  const allowedStations = useMemo(
    () => getAllowedStations(userProfile, stations),
    [userProfile, stations]
  );

  const [partnerTypeTab, setPartnerTypeTab] = useState('ALL'); // 'ALL' | 'CUSTOMER' | 'SUPPLIER'
  const [localSearch, setLocalSearch] = useState('');
  const [stationFilter, setStationFilter] = useState('ALL');
  const [profileStatusFilter, setProfileStatusFilter] = useState('ALL');
  const [sortConfig, setSortConfig] = useState({ key: 'customer_code', dir: 'asc' });

  const [revealedPiiIds, setRevealedPiiIds] = useState({});
  const [showModal, setShowModal] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteError, setDeleteError] = useState('');
  const [formError, setFormError] = useState('');
  const [notice, setNotice] = useState({ tone: '', text: '' });
  const [showSyncMstModal, setShowSyncMstModal] = useState(false);
  const [isSyncingMst, setIsSyncingMst] = useState(false);

  const initialForm = {
    partner_type: 'CUSTOMER',
    customer_code: '',
    company_name: '',
    tax_code: '',
    address: '',
    contact_person: '',
    phone_number: '',
    station_id: allowedStations.length === 1 ? String(allowedStations[0].id) : '',
    sales_owner_name: roleCode === 'SALES' ? userProfile?.full_name || '' : '',
    credit_limit: 50000000,
    credit_limit_liters: 2500,
    payment_term_days: 15,
    opening_debt: 0,
    allowed_plates: '',
  };

  const [formData, setFormData] = useState(initialForm);
  const [plateInput, setPlateInput] = useState('');

  const showNotice = (tone, text) => {
    setNotice({ tone, text: String(text || '').replace(/!+$/g, '') });
    setTimeout(() => setNotice({ tone: '', text: '' }), 5000);
  };

  const platesList = useMemo(
    () =>
      (formData.allowed_plates || '')
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean),
    [formData.allowed_plates]
  );

  const handleAddPlateTag = (e) => {
    if (e) e.preventDefault();
    const clean = normalizePlate(plateInput);
    if (!clean) return;
    if (!platesList.includes(clean)) {
      setFormData((prev) => ({
        ...prev,
        allowed_plates: [...platesList, clean].join(', '),
      }));
    }
    setPlateInput('');
  };

  const handleRemovePlateTag = (plateToRemove) => {
    setFormData((prev) => ({
      ...prev,
      allowed_plates: platesList.filter((p) => p !== plateToRemove).join(', '),
    }));
  };

  const handlePlateKeyDown = (e) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      handleAddPlateTag();
    }
  };

  const handleToggleRevealPii = (cust) => {
    if (!canRevealPii) return;
    const nextReveal = !revealedPiiIds[cust.id];
    setRevealedPiiIds((prev) => ({ ...prev, [cust.id]: nextReveal }));
    if (nextReveal && typeof logAuditEvent === 'function') {
      logAuditEvent({
        action: 'REVEAL_PII',
        action_name: `Xem đầy đủ MST/SĐT khách hàng (${cust.customer_code})`,
        module: 'CUSTOMER_DIRECTORY',
        module_name: 'Khách hàng B2B',
        target_id: cust.customer_code,
        target_name: cust.company_name,
      });
    }
  };

  const openCreateModal = (defaultType = null) => {
    const chosenType =
      defaultType ||
      (canViewSuppliers && partnerTypeTab === 'SUPPLIER' ? 'SUPPLIER' : 'CUSTOMER');
    const prefix = chosenType === 'SUPPLIER' ? 'NCC' : chosenType === 'BOTH' ? 'DT' : 'KH-B2B';
    const nextNum = String(unifiedDirectory.length + 1).padStart(2, '0');
    setEditingCustomer(null);
    setFormError('');
    setFormData({
      ...initialForm,
      partner_type: chosenType,
      customer_code: `${prefix}-${nextNum}`,
      credit_limit: chosenType === 'SUPPLIER' ? 0 : 50000000,
      credit_limit_liters: chosenType === 'SUPPLIER' ? 0 : 2500,
    });
    setPlateInput('');
    setShowModal(true);
  };

  const openEditModal = (cust) => {
    setEditingCustomer(cust);
    setFormError('');
    setFormData({
      partner_type: String(cust.partner_type || 'CUSTOMER').toUpperCase(),
      customer_code: cust.customer_code || '',
      company_name: cust.company_name || '',
      tax_code: cust.tax_code || '',
      address: cust.address || '',
      contact_person: cust.contact_person || '',
      phone_number: cust.phone_number || '',
      station_id: cust.station_id ? String(cust.station_id) : '',
      sales_owner_name: cust.sales_owner_name || '',
      credit_limit: Number(cust.credit_limit || 0),
      credit_limit_liters: Number(cust.credit_limit_liters || 0),
      payment_term_days: Number(cust.payment_term_days || 15),
      opening_debt: Number(cust.opening_debt || 0),
      allowed_plates: cust.allowed_plates || '',
    });
    setPlateInput('');
    setShowModal(true);
  };

  const handleFormSubmit = async (e) => {
    e.preventDefault();
    setFormError('');
    const cleanTax = normalizeTaxCodeDisplay(formData.tax_code || '');
    const canonicalCode = resolveCanonicalPartnerCode({
      tax_code: cleanTax,
      fallback_code: formData.customer_code,
      is_retail_pool: editingCustomer?.customer_code === 'KH-LE',
    });
    if (!formData.company_name.trim() || !canonicalCode) {
      setFormError('Vui lòng nhập đầy đủ mã đối tác (hoặc MST) và tên doanh nghiệp.');
      return;
    }

    const submitPayload = {
      ...formData,
      tax_code: cleanTax,
      customer_code: canonicalCode,
    };

    try {
      if (editingCustomer) {
        await updateCreditCustomer(editingCustomer.id, submitPayload);
        showNotice('ok', `Đã cập nhật và lưu Supabase hồ sơ ${canonicalCode}.`);
      } else {
        await createCreditCustomer(submitPayload);
        showNotice('ok', `Đã thêm mới và lưu Supabase hồ sơ ${canonicalCode}.`);
      }
      setShowModal(false);
    } catch (err) {
      setFormError(err?.message || 'Không thể lưu hồ sơ lên Supabase.');
    }
  };

  const handleConfirmSyncCodesToMst = async () => {
    if (typeof migrateAllPartnerCodesToTaxCode !== 'function') return;
    setIsSyncingMst(true);
    try {
      const res = await migrateAllPartnerCodesToTaxCode();
      setShowSyncMstModal(false);
      if (res?.errors?.length > 0) {
        showNotice(
          'flame',
          `Đã đồng bộ ${res.updatedPartners} đối tác & ${res.updatedCustomers} KH sang MST. Còn ${res.errors.length} lỗi: ${res.errors[0]}`
        );
      } else {
        showNotice(
          'ok',
          `Đã chuyển toàn bộ mã sang MST trên Supabase (${res.updatedPartners || 0} đối tác, ${res.updatedCustomers || 0} KH B2B, ${res.updatedOpeningCount || 0} dòng số dư ĐK).`
        );
      }
    } catch (err) {
      setShowSyncMstModal(false);
      showNotice('flame', err?.message || 'Không thể đồng bộ mã sang MST.');
    } finally {
      setIsSyncingMst(false);
    }
  };

  const openDeleteConfirm = (cust) => {
    if (cust.customer_code === 'KH-LE' || cust.is_retail_pool) {
      showNotice('flame', 'Bản ghi Khách hàng bán lẻ vãng lai là hệ thống cố định, không được xóa.');
      return;
    }
    setDeleteError('');
    setDeleteTarget(cust);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    if (deleteTarget.customer_code === 'KH-LE' || deleteTarget.is_retail_pool) {
      setDeleteError('Bản ghi Khách hàng bán lẻ vãng lai là hệ thống cố định, không được xóa.');
      return;
    }
    try {
      const res = await deleteCreditCustomer(deleteTarget.id);
      if (!res?.success) {
        const cleanMsg = String(
          res?.message || 'Khách hàng đang còn phát sinh chứng từ trong sổ cái, không thể xóa.'
        ).replace(/!+$/g, '');
        setDeleteError(cleanMsg);
        return;
      }
      showNotice('ok', `Đã xóa hồ sơ khách hàng ${deleteTarget.customer_code}.`);
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(err?.message || 'Không thể xóa hồ sơ khách hàng trên Supabase.');
    }
  };

  // Fail-closed theo trạm được phép của người dùng
  const scopedCustomers = useMemo(() => {
    const raw = Array.isArray(creditCustomers) ? creditCustomers : [];
    if (roleCode === 'STATION_MGR') {
      if (allowedStations.length === 0) return [];
      const stationFiltered = filterByStationScope(
        raw.filter((c) => !c.is_retail_pool && c.customer_code !== 'KH-LE'),
        userProfile,
        'ALL'
      );
      const retailRows = raw.filter((c) => c.is_retail_pool || c.customer_code === 'KH-LE');
      return [...retailRows, ...stationFiltered];
    }
    return raw;
  }, [creditCustomers, roleCode, allowedStations.length, userProfile]);

  // Hợp nhất Khách hàng B2B (b2b_customers) + Nhà cung cấp / Đối tác (partners) theo đúng RBAC
  const unifiedDirectory = useMemo(() => {
    const result = [...scopedCustomers].map((c) => ({
      ...c,
      partner_type: String(c.partner_type || 'CUSTOMER').toUpperCase(),
    }));
    if (!canViewSuppliers) return result;

    const seenPartnerIds = new Set(result.map((c) => c.partner_id).filter(Boolean).map(String));
    const seenCodes = new Set(result.map((c) => String(c.customer_code || '').trim().toUpperCase()).filter(Boolean));
    const seenTaxes = new Set(result.map((c) => String(c.tax_code || '').trim()).filter(Boolean));

    (Array.isArray(partners) ? partners : []).forEach((p) => {
      const pCode = String(p.partner_code || p.code || '').trim().toUpperCase();
      const pTax = String(p.tax_code || '').trim();
      if (seenPartnerIds.has(String(p.id))) return;
      if (pCode && seenCodes.has(pCode)) return;
      if (pTax && seenTaxes.has(pTax) && p.partner_type !== 'SUPPLIER') return;

      const resolvedType = ['CUSTOMER', 'SUPPLIER', 'BOTH'].includes(String(p.partner_type || '').toUpperCase())
        ? String(p.partner_type).toUpperCase()
        : p.is_supplier && p.is_customer
          ? 'BOTH'
          : p.is_supplier
            ? 'SUPPLIER'
            : 'CUSTOMER';

      result.push({
        ...p,
        id: p.id,
        partner_id: p.id,
        customer_code: pCode || `NCC-${String(p.id || '').slice(0, 6).toUpperCase()}`,
        company_name: p.partner_name || p.full_name || p.company_name || pCode,
        tax_code: pTax,
        address: p.address || '',
        contact_person: p.contact_person || '',
        phone_number: p.phone || p.phone_number || '',
        station_id: p.station_id || null,
        credit_limit: Number(p.credit_limit || 0),
        credit_limit_liters: Number(p.credit_limit_liters || 0),
        payment_term_days: Number(p.payment_term_days || 15),
        opening_debt: Number(resolvedType === 'SUPPLIER' ? (p.opening_credit_331 || 0) : (p.opening_debit_131 || 0)),
        allowed_plates: p.allowed_plates || '',
        partner_type: resolvedType,
        is_supplier_only: resolvedType === 'SUPPLIER',
        is_active: p.is_active !== false,
        is_locked: Boolean(p.is_locked),
      });
      if (pCode) seenCodes.add(pCode);
    });

    return result;
  }, [scopedCustomers, partners, canViewSuppliers]);

  const pendingMstSyncCount = useMemo(() => {
    return unifiedDirectory.filter((c) => {
      if (!c || c.is_retail_pool || c.customer_code === 'KH-LE') return false;
      const cleanTax = normalizeTaxCodeDisplay(c.tax_code || '');
      if (!isValidTaxCodeForPartnerCode(cleanTax)) return false;
      return String(c.customer_code || '').trim().toUpperCase() !== cleanTax;
    }).length;
  }, [unifiedDirectory]);

  const directoryCounts = useMemo(() => {
    const customersOnly = unifiedDirectory.filter(
      (c) => c.partner_type === 'CUSTOMER' || c.partner_type === 'BOTH' || c.is_retail_pool
    ).length;
    const suppliersOnly = unifiedDirectory.filter(
      (c) => c.partner_type === 'SUPPLIER' || c.partner_type === 'BOTH'
    ).length;
    return {
      all: unifiedDirectory.length,
      customers: customersOnly,
      suppliers: suppliersOnly,
    };
  }, [unifiedDirectory]);

  const stationMap = useMemo(() => {
    const m = {};
    (Array.isArray(stations) ? stations : []).forEach((s) => {
      m[String(s.id)] = s.station_code || s.code || s.station_name;
    });
    return m;
  }, [stations]);

  const filteredCustomers = useMemo(() => {
    const q = (searchQuery || localSearch).trim().toLowerCase();
    const list = unifiedDirectory.filter((c) => {
      const isRetail = Boolean(c.is_retail_pool || c.customer_code === 'KH-LE');
      const pType = String(c.partner_type || 'CUSTOMER').toUpperCase();
      if (canViewSuppliers) {
        if (partnerTypeTab === 'CUSTOMER' && pType === 'SUPPLIER' && !isRetail) return false;
        if (partnerTypeTab === 'SUPPLIER' && pType === 'CUSTOMER') return false;
      }

      if (stationFilter !== 'ALL') {
        if (stationFilter === 'SYSTEM' && !isRetail) return false;
        if (stationFilter !== 'SYSTEM' && String(c.station_id) !== String(stationFilter)) return false;
      }

      if (profileStatusFilter !== 'ALL') {
        if (profileStatusFilter === 'SYSTEM' && !isRetail) return false;
        if (profileStatusFilter === 'LOCKED' && (!c.is_locked || isRetail)) return false;
        if (profileStatusFilter === 'INACTIVE' && c.is_active !== false) return false;
        if (
          profileStatusFilter === 'ACTIVE' &&
          (isRetail || c.is_locked || c.is_active === false)
        ) {
          return false;
        }
      }

      if (q) {
        const hay = [
          c.customer_code,
          c.company_name,
          c.tax_code,
          c.contact_person,
          c.allowed_plates,
          c.phone_number,
          pType,
        ]
          .map((v) => String(v || '').toLowerCase())
          .join(' ');
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const dirMul = sortConfig.dir === 'desc' ? -1 : 1;
    return [...list].sort((a, b) => {
      if (sortConfig.key === 'credit_limit') {
        return (Number(a.credit_limit || 0) - Number(b.credit_limit || 0)) * dirMul;
      }
      if (sortConfig.key === 'company_name') {
        return String(a.company_name || '').localeCompare(String(b.company_name || '')) * dirMul;
      }
      return String(a.customer_code || '').localeCompare(String(b.customer_code || '')) * dirMul;
    });
  }, [unifiedDirectory, canViewSuppliers, partnerTypeTab, searchQuery, localSearch, stationFilter, profileStatusFilter, sortConfig]);

  const toggleSort = (key) => {
    setSortConfig((prev) => ({
      key,
      dir: prev.key === key && prev.dir === 'asc' ? 'desc' : 'asc',
    }));
  };

  const stats = useMemo(() => {
    const tabScopedList = unifiedDirectory.filter((c) => {
      const isRetail = Boolean(c.is_retail_pool || c.customer_code === 'KH-LE');
      const pType = String(c.partner_type || 'CUSTOMER').toUpperCase();
      if (!canViewSuppliers) return true;
      if (partnerTypeTab === 'CUSTOMER') return pType === 'CUSTOMER' || pType === 'BOTH' || isRetail;
      if (partnerTypeTab === 'SUPPLIER') return pType === 'SUPPLIER' || pType === 'BOTH';
      return true;
    });
    const b2bList = tabScopedList.filter((c) => !c.is_retail_pool && c.customer_code !== 'KH-LE');
    const activeCount = b2bList.filter((c) => c.is_active !== false).length;
    const lockedCount = b2bList.filter((c) => Boolean(c.is_locked)).length;
    const supplierCount = b2bList.filter((c) => c.partner_type === 'SUPPLIER' || c.partner_type === 'BOTH').length;
    const hasLimits = b2bList.some((c) => Number(c.credit_limit || 0) > 0);
    const totalLimit = hasLimits
      ? b2bList.reduce((s, c) => s + Number(c.credit_limit || 0), 0)
      : null;
    const hasLiters = b2bList.some((c) => Number(c.credit_limit_liters || 0) > 0);
    const totalLiters = hasLiters
      ? b2bList.reduce((s, c) => s + Number(c.credit_limit_liters || 0), 0)
      : null;

    return {
      activeCount,
      supplierCount,
      lockedCount,
      totalLimit,
      totalLiters,
      totalProfiles: tabScopedList.length,
    };
  }, [unifiedDirectory, canViewSuppliers, partnerTypeTab]);

  return (
    <div className="space-y-[20px]">
      {/* Tiêu đề màn hình + duy nhất 1 nút chính --teal */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="erp-page-title">
            {canViewSuppliers ? 'Khách hàng B2B & Nhà cung cấp' : 'Khách hàng B2B'}
          </h1>
          <p className="text-[13px] leading-5 text-[var(--mute)]">
            {canViewSuppliers
              ? 'Danh bạ pháp lý đối tác (Khách hàng 131 & Nhà cung cấp 331), thông tin liên hệ và hạn mức hợp đồng'
              : 'Danh bạ pháp lý, thông tin liên hệ và hạn mức hợp đồng'}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <ExcelImportExportBar
            schemaKey="PARTNERS"
            exportRows={(unifiedDirectory || []).map((c) => {
              const st = (stations || []).find((s) => String(s.id) === String(c.station_id));
              return {
                partner_type: c.partner_type || 'CUSTOMER',
                code: c.customer_code || c.code || '',
                name: c.company_name || c.name || '',
                tax_code: c.tax_code || '',
                phone: c.phone_number || c.phone || '',
                email: c.email || '',
                address: c.address || '',
                credit_limit: Number(c.credit_limit || 0),
                payment_term_days: Number(c.payment_term_days || 15),
                opening_balance: Number(c.opening_debt ?? c.opening_balance ?? 0),
                station_code: st?.station_code || st?.code || '',
              };
            })}
            hideImport={!canEdit}
            onImportRows={
              canEdit
                ? async (validRows) => {
                    let count = 0;
                    let supplierCount = 0;
                    const existingKeys = new Set(
                      [...(unifiedDirectory || []), ...(partners || [])]
                        .flatMap((c) => [normalizeTaxCodeKey(c.tax_code), c.customer_code, c.partner_code])
                        .filter(Boolean)
                        .map((k) => String(k).trim().toUpperCase())
                    );
                    let autoSeq = (unifiedDirectory || []).length + 1;
                    const generateUniqueCode = (prefix, mstVal) => {
                      const cleanMst = normalizeTaxCodeDisplay(mstVal);
                      if (isValidTaxCodeForPartnerCode(cleanMst) && !existingKeys.has(cleanMst)) {
                        return cleanMst;
                      }
                      while (true) {
                        const candidate = `${prefix}-${String(autoSeq).padStart(3, '0')}`;
                        autoSeq += 1;
                        if (!existingKeys.has(candidate.toUpperCase())) return candidate.toUpperCase();
                      }
                    };

                    const failedRows = [];
                    for (let idx = 0; idx < validRows.length; idx += 1) {
                      const r = validRows[idx];
                      const mst = normalizeTaxCodeDisplay(r.tax_code || '');
                      const mstKey = normalizeTaxCodeKey(mst);
                      const partnerType = String(r.partner_type || 'CUSTOMER').trim().toUpperCase();
                      const rawCode = String(r.code || '').trim().toUpperCase();
                      if ((mstKey && existingKeys.has(mstKey)) || (rawCode && existingKeys.has(rawCode))) {
                        continue;
                      }
                      // Ưu tiên lấy MST làm Mã KH / Mã NCC duy nhất
                      const finalCode = isValidTaxCodeForPartnerCode(mst)
                        ? mst
                        : rawCode ||
                          generateUniqueCode(
                            partnerType === 'SUPPLIER' ? 'NCC' : partnerType === 'BOTH' ? 'DT' : 'KH-B2B',
                            mst
                          );
                      const matchedSt = (stations || []).find(
                        (s) =>
                          String(s.station_code || s.code || '').toUpperCase() ===
                          String(r.station_code || '').trim().toUpperCase()
                      );
                      try {
                        await createCreditCustomer?.({
                          customer_code: finalCode,
                          company_name: r.name,
                          tax_code: mst,
                          phone_number: r.phone || '',
                          email: r.email || '',
                          address: r.address || '',
                          credit_limit: Number(r.credit_limit || 0),
                          payment_term_days: Number(r.payment_term_days || 15),
                          opening_debt: Number(r.opening_balance || 0),
                          station_id: matchedSt?.id || (allowedStations?.length === 1 ? allowedStations[0].id : null),
                          partner_type: partnerType,
                        });
                        if (mstKey) existingKeys.add(mstKey);
                        existingKeys.add(finalCode.toUpperCase());
                        count += 1;
                        if (partnerType === 'SUPPLIER') supplierCount += 1;
                      } catch (err) {
                        failedRows.push(`Dòng ${idx + 1} (${finalCode}): ${err?.message || 'Lỗi lưu DB'}`);
                      }
                    }

                    if (failedRows.length > 0) {
                      throw new Error(
                        `Đã lưu ${count}/${validRows.length} dòng lên Supabase. Lỗi ${failedRows.length} dòng: ${failedRows.slice(0, 3).join(' | ')}`
                      );
                    }

                    const notes = [];
                    if (supplierCount > 0) notes.push(`gồm ${supplierCount} NCC`);
                    if (count < validRows.length) notes.push('đã bỏ qua các MST/mã trùng');
                    notes.push('đã đồng bộ bền vững lên Supabase');
                    return { importedCount: count, message: notes.join('; ') };
                  }
                : null
            }
            onNotify={({ type, text }) => showNotice(type === 'error' ? 'flame' : 'ok', text)}
          />
          {canViewSuppliers && (
            <Button
              variant="secondary"
              size="md"
              icon="ph-arrows-clockwise"
              onClick={() => setShowSyncMstModal(true)}
              title="Đổi toàn bộ mã KH-xxx / DT-xxx / NCC-xxx hiện có sang Mã số thuế (MST) trên Supabase"
            >
              Đồng bộ Mã → MST
              {pendingMstSyncCount > 0 && (
                <span className="ml-1.5 px-1.5 py-0.5 text-[10px] font-bold rounded-full bg-[var(--fuel-soft)] text-[var(--fuel)]">
                  {pendingMstSyncCount}
                </span>
              )}
            </Button>
          )}
          {canEdit && (
            <Button variant="primary" size="md" icon="ph-plus" onClick={() => openCreateModal()}>
              {canViewSuppliers ? 'Thêm đối tác' : 'Thêm khách hàng'}
            </Button>
          )}
        </div>
      </div>

      {canViewSuppliers && pendingMstSyncCount > 0 && (
        <div className="px-4 py-3 rounded-[var(--radius-md)] border border-[var(--fuel)]/40 bg-[var(--fuel-soft)]/50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[13px]">
          <div className="flex items-center gap-2 text-[var(--ink)]">
            <i className="ph ph-info text-[18px] text-[var(--fuel)] shrink-0" aria-hidden="true" />
            <span>
              Đang có <strong className="erp-mono">{pendingMstSyncCount}</strong> hồ sơ KH/NCC vẫn dùng mã cũ (<span className="erp-mono">KH-xxx / DT-xxx / NCC-xxx</span>) thay vì MST. Bấm nút bên cạnh để đổi sạch sang MST trên Supabase.
            </span>
          </div>
          <Button
            variant="primary"
            size="sm"
            icon="ph-arrows-clockwise"
            disabled={isSyncingMst}
            onClick={() => setShowSyncMstModal(true)}
          >
            {isSyncingMst ? 'Đang đồng bộ...' : `Đồng bộ ${pendingMstSyncCount} mã → MST`}
          </Button>
        </div>
      )}

      {/* Bộ chuyển tab Đối tác: Khách hàng B2B / Nhà cung cấp (chỉ Giám đốc & Kế toán) */}
      {canViewSuppliers && (
        <div className="inline-flex items-center gap-1 p-1 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)]">
          {[
            { id: 'ALL', label: `Tất cả đối tác (${directoryCounts.all})` },
            { id: 'CUSTOMER', label: `Khách hàng B2B (${directoryCounts.customers})` },
            { id: 'SUPPLIER', label: `Nhà cung cấp (${directoryCounts.suppliers})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setPartnerTypeTab(tab.id)}
              className={`px-3 py-1.5 rounded-[var(--radius-sm)] text-[12px] font-semibold transition-colors cursor-pointer ${
                partnerTypeTab === tab.id
                  ? 'bg-[var(--teal)] text-white'
                  : 'text-[var(--ink-2)] hover:bg-[var(--surface-muted)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      )}

      {notice.text && (
        <div
          className={`px-3 py-2 rounded-[var(--radius-md)] border text-[13px] flex items-center justify-between gap-3 ${
            notice.tone === 'flame'
              ? 'bg-[var(--flame-soft)] border-[var(--flame)] text-[var(--flame)]'
              : 'bg-[var(--ok-soft)] border-[var(--line)] text-[var(--ok)]'
          }`}
        >
          <span>{notice.text}</span>
          <Button variant="link" size="sm" onClick={() => setNotice({ tone: '', text: '' })}>
            Đóng
          </Button>
        </div>
      )}

      {/* 4 Thẻ KPI Danh bạ (Không chứa dư nợ phát sinh) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-[16px]">
        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
            {canViewSuppliers && partnerTypeTab === 'SUPPLIER'
              ? 'Số nhà cung cấp hoạt động'
              : canViewSuppliers && partnerTypeTab === 'ALL'
                ? 'Số đối tác hoạt động'
                : 'Số khách hoạt động'}
          </span>
          <div className="erp-kpi-value">{stats.activeCount}</div>
          <span className="text-[11px] leading-4 text-[var(--mute)]">
            {canViewSuppliers && partnerTypeTab === 'SUPPLIER'
              ? `Tổng ${stats.totalProfiles} hồ sơ nhà cung cấp`
              : canViewSuppliers && partnerTypeTab === 'CUSTOMER'
                ? `Tổng ${stats.totalProfiles} hồ sơ khách hàng`
                : `Tổng ${stats.totalProfiles} hồ sơ trong danh bạ`}
          </span>
        </div>

        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
            Tổng hạn mức
          </span>
          <div
            className={
              stats.totalLimit !== null
                ? 'erp-kpi-value truncate'
                : 'text-[15px] font-semibold leading-6 text-[var(--mute)]'
            }
          >
            {formatMoney(stats.totalLimit)}
          </div>
          <span className="text-[11px] leading-4 text-[var(--mute)]">
            Trần tín dụng theo hợp đồng
          </span>
        </div>

        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
            Trần khối lượng
          </span>
          <div
            className={
              stats.totalLiters !== null
                ? 'erp-kpi-value truncate'
                : 'text-[15px] font-semibold leading-6 text-[var(--mute)]'
            }
          >
            {formatLiters(stats.totalLiters)}
          </div>
          <span className="text-[11px] leading-4 text-[var(--mute)]">
            Định mức lít cấp theo kỳ
          </span>
        </div>

        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
            Hồ sơ đang khóa
          </span>
          <div className="erp-kpi-value">{stats.lockedCount}</div>
          <span className="text-[11px] leading-4 text-[var(--mute)]">
            Khóa xuất hàng hoặc hết hạn
          </span>
        </div>
      </div>

      {/* Thanh tìm kiếm & bộ lọc gắn liền mép trên bảng (không tách card riêng) */}
      <DataTableShell>
        <div className="px-3 py-2.5 border-b border-[var(--line)] bg-[var(--surface)] flex flex-col md:flex-row md:items-center justify-between gap-2">
          <div className="relative w-full md:w-[280px]">
            <i
              className="ph ph-magnifying-glass text-[16px] leading-none text-[var(--mute)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={localSearch}
              onChange={(e) => setLocalSearch(e.target.value)}
              placeholder="Tìm mã, tên khách, MST, biển số..."
              aria-label="Tìm khách hàng B2B"
              className="erp-input erp-input-search w-full !pl-9"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={stationFilter}
              onChange={(e) => setStationFilter(e.target.value)}
              aria-label="Lọc theo trạm"
              className="erp-input cursor-pointer"
            >
              <option value="ALL">Tất cả trạm</option>
              <option value="SYSTEM">Hệ thống cố định</option>
              {allowedStations.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.station_code} - {st.station_name}
                </option>
              ))}
            </select>

            <select
              value={profileStatusFilter}
              onChange={(e) => setProfileStatusFilter(e.target.value)}
              aria-label="Lọc theo trạng thái hồ sơ"
              className="erp-input cursor-pointer"
            >
              <option value="ALL">Tất cả trạng thái</option>
              <option value="ACTIVE">Hoạt động</option>
              <option value="LOCKED">Đang khóa</option>
              <option value="INACTIVE">Ngừng dùng</option>
              <option value="SYSTEM">Hệ thống cố định</option>
            </select>
          </div>
        </div>

        {/* Bảng Danh bạ đúng 8 cột (7 cột dữ liệu + 1 cột hành động) */}
        <table className="erp-table">
          <thead>
            <tr>
              <th
                data-sorted={sortConfig.key === 'customer_code'}
                onClick={() => toggleSort('customer_code')}
                className="cursor-pointer select-none"
              >
                Mã
                <SortArrow
                  active={sortConfig.key === 'customer_code'}
                  direction={sortConfig.dir}
                />
              </th>
              <th
                data-sorted={sortConfig.key === 'company_name'}
                onClick={() => toggleSort('company_name')}
                className="cursor-pointer select-none"
              >
                Tên khách hàng
                <SortArrow
                  active={sortConfig.key === 'company_name'}
                  direction={sortConfig.dir}
                />
              </th>
              <th>MST</th>
              <th>Người liên hệ</th>
              <th>Trạm quản lý</th>
              <th
                data-sorted={sortConfig.key === 'credit_limit'}
                onClick={() => toggleSort('credit_limit')}
                className="num cursor-pointer select-none"
              >
                Hạn mức
                <SortArrow
                  active={sortConfig.key === 'credit_limit'}
                  direction={sortConfig.dir}
                />
              </th>
              <th>Trạng thái hồ sơ</th>
              <th className="text-right">Hành động</th>
            </tr>
          </thead>
          <tbody>
            {filteredCustomers.length === 0 ? (
              <tr>
                <td colSpan={8} className="p-0">
                  <EmptyState
                    message={
                      roleCode === 'STATION_MGR' && allowedStations.length === 0
                        ? 'Tài khoản chưa được gán trạm phụ trách.'
                        : 'Không tìm thấy hồ sơ khách hàng phù hợp.'
                    }
                    actionHint="Thử đổi từ khóa tìm kiếm hoặc bộ lọc."
                    className="border-0 rounded-none"
                  />
                </td>
              </tr>
            ) : (
              filteredCustomers.map((cust) => {
                const isRetail = Boolean(cust.is_retail_pool || cust.customer_code === 'KH-LE');
                const isRevealed = Boolean(revealedPiiIds[cust.id]);
                const maskedTax = cust.tax_code
                  ? formatMaskedField('mst', cust.tax_code, isRevealed)
                  : '—';
                const maskedPhone = cust.phone_number
                  ? formatMaskedField('phone', cust.phone_number, isRevealed)
                  : '';
                const stationLabel = isRetail
                  ? 'Toàn hệ thống'
                  : stationMap[String(cust.station_id)] || cust.station_name || 'Toàn hệ thống';

                let statusBadgeTone = 'ok';
                let statusBadgeLabel = 'Hoạt động';
                let statusBadgeVariant = 'soft';
                if (isRetail) {
                  statusBadgeTone = 'neutral';
                  statusBadgeLabel = 'Hệ thống cố định';
                  statusBadgeVariant = 'outline';
                } else if (cust.is_active === false) {
                  statusBadgeTone = 'neutral';
                  statusBadgeLabel = 'Ngừng dùng';
                } else if (cust.is_locked) {
                  statusBadgeTone = 'flame';
                  statusBadgeLabel = 'Đang khóa';
                }

                const hasLimit = Number(cust.credit_limit || 0) > 0;

                return (
                  <tr
                    key={cust.id}
                    className={isRetail ? '!bg-[var(--surface-muted)]' : ''}
                  >
                    <td className="erp-mono text-[13px] font-medium whitespace-nowrap">
                      {cust.customer_code}
                    </td>
                    <td className="min-w-[220px]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-semibold text-[var(--ink)]">
                          {cust.company_name}
                        </span>
                        {isRetail ? (
                          <span className="text-[11px] leading-4 text-[var(--mute)]">
                            Hệ thống cố định
                          </span>
                        ) : cust.partner_type === 'SUPPLIER' ? (
                          <Badge tone="fuel" variant="soft">NCC</Badge>
                        ) : cust.partner_type === 'BOTH' ? (
                          <Badge tone="teal" variant="soft">KH + NCC</Badge>
                        ) : (
                          canViewSuppliers && <Badge tone="neutral" variant="outline">KH</Badge>
                        )}
                      </div>
                    </td>
                    <td className="erp-mono text-[13px] whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <span>{maskedTax}</span>
                        {cust.tax_code && canRevealPii && (
                          <button
                            type="button"
                            onClick={() => handleToggleRevealPii(cust)}
                            title={isRevealed ? 'Ẩn thông tin' : 'Hiện đầy đủ MST/SĐT'}
                            aria-label={isRevealed ? 'Ẩn thông tin' : 'Hiện đầy đủ MST và SĐT'}
                            className="text-[var(--mute)] hover:text-[var(--teal)] cursor-pointer"
                          >
                            <i
                              className={`ph ${isRevealed ? 'ph-eye-slash' : 'ph-eye'} text-[14px] leading-none`}
                              aria-hidden="true"
                            />
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="text-[13px] whitespace-nowrap">
                      <div>{cust.contact_person || '—'}</div>
                      {maskedPhone && (
                        <div className="erp-mono text-[11px] leading-4 text-[var(--mute)]">
                          {maskedPhone}
                        </div>
                      )}
                    </td>
                    <td
                      className={
                        stationLabel === 'Toàn hệ thống'
                          ? 'font-sans text-[13px] text-[var(--ink-2)] whitespace-nowrap'
                          : 'erp-mono text-[13px] whitespace-nowrap'
                      }
                    >
                      {stationLabel}
                    </td>
                    <td className="num whitespace-nowrap font-semibold">
                      {isRetail
                        ? 'Không nợ'
                        : cust.partner_type === 'SUPPLIER'
                          ? 'Nhà cung cấp (331)'
                          : hasLimit
                            ? formatMoney(cust.credit_limit)
                            : 'Chưa có dữ liệu'}
                    </td>
                    <td className="whitespace-nowrap">
                      <Badge tone={statusBadgeTone} variant={statusBadgeVariant}>
                        {statusBadgeLabel}
                      </Badge>
                    </td>
                    <td className="text-right whitespace-nowrap">
                      {canEdit ? (
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => openEditModal(cust)}
                          >
                            Sửa
                          </Button>
                          {!isRetail && (
                            <button
                              type="button"
                              onClick={() => openDeleteConfirm(cust)}
                              title="Xóa hồ sơ khách hàng"
                              aria-label={`Xóa hồ sơ ${cust.customer_code}`}
                              className="w-7 h-7 inline-flex items-center justify-center rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--flame)] hover:bg-[var(--flame-soft)] cursor-pointer"
                            >
                              <i className="ph ph-trash text-[16px] leading-none" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="text-[11px] text-[var(--mute)]">—</span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </DataTableShell>

      {/* Modal Thêm / Chỉnh sửa hồ sơ khách hàng B2B */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-[#12232B]/40 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-2xl w-full border border-[var(--line)] overflow-hidden my-6">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <div>
                <h3 className="erp-card-title">
                  {editingCustomer
                    ? `Chỉnh sửa hồ sơ: ${editingCustomer.company_name}`
                    : 'Thêm hồ sơ khách hàng B2B'}
                </h3>
                <p className="erp-caption">
                  Thông tin pháp lý, hạn mức hợp đồng và biển số xe được phép cấp hàng
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                aria-label="Đóng hộp thoại"
                className="w-8 h-8 rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--ink)] hover:bg-[var(--surface-muted)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-[16px] leading-none" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleFormSubmit} className="p-4 space-y-4 max-h-[80vh] overflow-y-auto">
              {formError && (
                <div className="p-2.5 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)] text-[13px] text-[var(--flame)]">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {canViewSuppliers && editingCustomer?.customer_code !== 'KH-LE' && (
                  <div className="space-y-1 sm:col-span-2">
                    <label className="block erp-label">Loại đối tác *</label>
                    <select
                      value={formData.partner_type || 'CUSTOMER'}
                      onChange={(e) => {
                        const nextType = e.target.value;
                        setFormData((prev) => {
                          const shouldSwapPrefix =
                            !editingCustomer && /^(KH-B2B-|NCC-|DT-)\d+$/.test(prev.customer_code || '');
                          const nextPrefix = nextType === 'SUPPLIER' ? 'NCC' : nextType === 'BOTH' ? 'DT' : 'KH-B2B';
                          const suffix = String(prev.customer_code || '').split('-').pop() || '01';
                          return {
                            ...prev,
                            partner_type: nextType,
                            customer_code: shouldSwapPrefix ? `${nextPrefix}-${suffix}` : prev.customer_code,
                          };
                        });
                      }}
                      className="erp-input w-full font-semibold"
                    >
                      <option value="CUSTOMER">Khách hàng B2B (Công nợ phải thu 131)</option>
                      <option value="SUPPLIER">Nhà cung cấp đầu mối / dịch vụ (Công nợ phải trả 331)</option>
                      <option value="BOTH">Vừa là Khách hàng vừa là Nhà cung cấp (131 & 331)</option>
                    </select>
                  </div>
                )}
                <FieldInput
                  label="Mã số thuế (MST — tự động làm Mã định danh)"
                  value={formData.tax_code}
                  onChange={(e) => {
                    const nextTax = e.target.value;
                    const normalizedTax = normalizeTaxCodeDisplay(nextTax);
                    setFormData((prev) => ({
                      ...prev,
                      tax_code: nextTax,
                      customer_code:
                        editingCustomer?.customer_code === 'KH-LE'
                          ? 'KH-LE'
                          : isValidTaxCodeForPartnerCode(normalizedTax)
                          ? normalizedTax
                          : prev.customer_code,
                    }));
                  }}
                  placeholder="VD: 0301234567 hoặc 0301234567-001"
                  inputClassName="erp-mono"
                />

                <FieldInput
                  label={formData.partner_type === 'SUPPLIER' ? 'Mã nhà cung cấp (= MST) *' : 'Mã đối tác / khách hàng (= MST) *'}
                  required
                  disabled={editingCustomer?.customer_code === 'KH-LE'}
                  value={formData.customer_code}
                  onChange={(e) =>
                    setFormData({ ...formData, customer_code: e.target.value.toUpperCase() })
                  }
                  placeholder="Tự điền theo MST (hoặc KH-xxx nếu cá nhân)"
                  inputClassName="erp-mono"
                />

                <FieldInput
                  label="Tên doanh nghiệp / khách hàng *"
                  required
                  value={formData.company_name}
                  onChange={(e) => setFormData({ ...formData, company_name: e.target.value })}
                  className="sm:col-span-2"
                />

                <FieldInput
                  label="Địa chỉ trụ sở"
                  value={formData.address}
                  onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                  className="sm:col-span-2"
                />

                <FieldInput
                  label="Người liên hệ"
                  value={formData.contact_person}
                  onChange={(e) => setFormData({ ...formData, contact_person: e.target.value })}
                />

                <FieldInput
                  label="Số điện thoại"
                  type="tel"
                  inputMode="tel"
                  value={formData.phone_number}
                  onChange={(e) => setFormData({ ...formData, phone_number: e.target.value })}
                  inputClassName="erp-mono"
                />

                <div className="space-y-1">
                  <label className="block erp-label">Trạm quản lý</label>
                  <select
                    value={formData.station_id}
                    onChange={(e) => setFormData({ ...formData, station_id: e.target.value })}
                    className="erp-input w-full"
                  >
                    <option value="">Toàn hệ thống</option>
                    {allowedStations.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.station_code} - {st.station_name}
                      </option>
                    ))}
                  </select>
                </div>

                <FieldInput
                  label="Nhân viên kinh doanh"
                  value={formData.sales_owner_name}
                  onChange={(e) => setFormData({ ...formData, sales_owner_name: e.target.value })}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 bg-[var(--surface-muted)] rounded-[var(--radius-md)] border border-[var(--line)]">
                <div className="space-y-1">
                  <label className="block erp-label">Hạn mức tiền nợ (VNĐ)</label>
                  <CurrencyInput
                    min={0}
                    required
                    value={formData.credit_limit}
                    onChange={(val) => setFormData({ ...formData, credit_limit: val })}
                    className="erp-input w-full font-semibold"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block erp-label">Trần khối lượng (Lít)</label>
                  <CurrencyInput
                    allowDecimal
                    maxDecimals={2}
                    min={0}
                    value={formData.credit_limit_liters}
                    onChange={(val) => setFormData({ ...formData, credit_limit_liters: val })}
                    className="erp-input w-full font-semibold"
                  />
                </div>
                <FieldInput
                  label="Kỳ hạn nợ (ngày)"
                  type="number"
                  min={1}
                  max={120}
                  required
                  value={formData.payment_term_days}
                  onChange={(e) =>
                    setFormData({ ...formData, payment_term_days: Number(e.target.value) })
                  }
                />
              </div>

              <div className="space-y-2">
                <label className="block erp-label">
                  Biển số xe được phép cấp hàng ({platesList.length} xe)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={plateInput}
                    onChange={(e) => setPlateInput(e.target.value.toUpperCase())}
                    onKeyDown={handlePlateKeyDown}
                    placeholder="Nhập biển số rồi nhấn Enter"
                    className="erp-input erp-mono flex-1"
                  />
                  <Button variant="secondary" size="md" onClick={handleAddPlateTag}>
                    Thêm xe
                  </Button>
                </div>
                <div className="min-h-[44px] p-2.5 bg-[var(--surface-muted)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-wrap gap-1.5 items-center">
                  {platesList.length === 0 ? (
                    <span className="text-[11px] text-[var(--mute)]">
                      Chưa đăng ký biển số xe.
                    </span>
                  ) : (
                    platesList.map((plate) => (
                      <span
                        key={plate}
                        className="inline-flex items-center gap-1 h-[24px] px-2 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-sm)] erp-mono text-[11px] font-semibold text-[var(--ink)]"
                      >
                        <span>{plate}</span>
                        <button
                          type="button"
                          onClick={() => handleRemovePlateTag(plate)}
                          aria-label={`Xóa biển số ${plate}`}
                          className="text-[var(--mute)] hover:text-[var(--flame)] cursor-pointer"
                        >
                          <i className="ph ph-x text-[12px] leading-none" aria-hidden="true" />
                        </button>
                      </span>
                    ))
                  )}
                </div>
              </div>

              <div className="pt-3 border-t border-[var(--line)] flex items-center justify-end gap-2">
                <Button variant="secondary" size="md" onClick={() => setShowModal(false)}>
                  Hủy
                </Button>
                <button
                  type="submit"
                  className="h-[32px] px-3 rounded-[var(--radius-md)] bg-[var(--teal)] hover:bg-[var(--teal-hover)] text-white text-[13px] font-semibold cursor-pointer inline-flex items-center justify-center"
                >
                  {editingCustomer ? 'Lưu cập nhật' : 'Lưu hồ sơ'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal xác nhận xóa an toàn (nút danger cao 40px, không window.confirm) */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-[#12232B]/40 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-md w-full border border-[var(--line)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <h3 className="erp-card-title">Xác nhận xóa hồ sơ</h3>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                aria-label="Đóng hộp thoại xác nhận"
                className="w-8 h-8 rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--ink)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-[16px] leading-none" aria-hidden="true" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-[13px]">
              <p className="text-[var(--ink)]">
                Bạn xác nhận xóa hồ sơ{' '}
                <span className="erp-mono font-semibold">{deleteTarget.customer_code}</span>{' '}
                ({deleteTarget.company_name}) khỏi danh bạ.
              </p>
              {deleteError && (
                <div className="p-2.5 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)] text-[13px] text-[var(--flame)]">
                  {deleteError}
                </div>
              )}
            </div>
            <div className="px-4 py-3 bg-[var(--surface-muted)] border-t border-[var(--line)] flex items-center justify-end gap-2">
              <Button variant="secondary" size="lg" onClick={() => setDeleteTarget(null)}>
                Hủy
              </Button>
              <Button variant="danger" size="lg" onClick={handleConfirmDelete}>
                Xác nhận xóa
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Modal xác nhận chuẩn hóa hàng loạt Mã KH & NCC -> MST trên Supabase */}
      {showSyncMstModal && (
        <div className="fixed inset-0 z-50 bg-[#12232B]/40 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-lg w-full border border-[var(--line)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <h3 className="erp-card-title">Chuẩn hóa toàn bộ Mã KH & NCC → MST</h3>
              <button
                type="button"
                disabled={isSyncingMst}
                onClick={() => setShowSyncMstModal(false)}
                aria-label="Đóng hộp thoại đồng bộ MST"
                className="w-8 h-8 rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--ink)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-[16px] leading-none" aria-hidden="true" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-[13px] text-[var(--ink)]">
              <p>
                Hệ thống sẽ tự động cập nhật mã định danh (<span className="erp-mono">KH-xxx / DT-xxx / NCC-xxx</span>) của toàn bộ Khách hàng B2B, Nhà cung cấp và Số dư Công nợ đầu kỳ trên Supabase thành đúng <strong>Mã số thuế (MST)</strong>.
              </p>
              <div className="p-3 rounded-[var(--radius-md)] bg-[var(--surface-muted)] border border-[var(--line)] space-y-1 text-[12px] text-[var(--ink-2)]">
                <div>• Hồ sơ cần chuẩn hóa hiện phát hiện: <strong className="erp-mono text-[var(--ink)]">{pendingMstSyncCount}</strong> hồ sơ có MST hợp lệ.</div>
                <div>• Giữ nguyên tuyệt đối <span className="erp-mono font-semibold">KH-LE</span> (Khách bán lẻ hệ thống) và các khách cá nhân chưa có MST.</div>
                <div>• Không làm mất hay gãy liên kết hóa đơn, chốt ca, số dư công nợ (do DB liên kết bằng khóa ngoại UUID).</div>
              </div>
            </div>
            <div className="px-4 py-3 bg-[var(--surface-muted)] border-t border-[var(--line)] flex items-center justify-end gap-2">
              <Button variant="secondary" size="md" disabled={isSyncingMst} onClick={() => setShowSyncMstModal(false)}>
                Hủy
              </Button>
              <Button variant="primary" size="md" icon="ph-arrows-clockwise" disabled={isSyncingMst} onClick={handleConfirmSyncCodesToMst}>
                {isSyncingMst ? 'Đang đồng bộ Supabase...' : 'Thực hiện đồng bộ MST'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
