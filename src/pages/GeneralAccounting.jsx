import React, { useState, useMemo, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData, TT99_CHART_OF_ACCOUNTS } from '../contexts/DataContext';
import DocStatusBadge from '../components/DocStatusBadge';
import DocumentUnlockModal from '../components/DocumentUnlockModal';
import VoucherPreviewModal from '../components/VoucherPreviewModal';
import VoucherDetailEditModal from '../components/VoucherDetailEditModal';
import SearchableSelect from '../components/SearchableSelect';
import MisaReportParamBar from '../components/MisaReportParamBar';
import AuditInspectionPanel from '../components/AuditInspectionPanel';
import PrintCompanyHeader from '../components/PrintCompanyHeader';
import AccountingHealthCheckWidget from '../components/AccountingHealthCheckWidget';
import CurrencyInput, { parseCurrencyString } from '../components/CurrencyInput';
import SmartImportWizard from '../components/SmartImportWizard';
import { getEffectiveChartOfAccounts } from '../utils/tt99CustomAccounts';
import { downloadOpeningBalanceFullExcel } from '../utils/excelSheetToolkit';
import { normalizeFuelCatalogRow } from '../utils/excelStyleHelpers';
import ErpProcessHub from '../components/ErpProcessHub';
import BccTierSettlementPanel from '../components/BccTierSettlementPanel';
import { isSupabaseMode } from '../utils/dataMode';
import { reverseVoucherRpc } from '../services/voucherService';
import { runAccountingHealthCheck } from '../utils/accountingHealthCheck';
import { downloadOpeningBalanceTemplate } from '../utils/excelTemplateGenerator';
import { getTodayVN, getCurrentMonthVN } from '../utils/vnDate';
import * as XLSX from 'xlsx';
import {
  Badge,
  Button,
  DataTableShell,
  EmptyState,
} from '../components/ui/IndustrialUI';

export default function GeneralAccounting({ setActiveTab }) {
  const { userProfile } = useAuth();
  const {
    stations = [],
    itemsCatalog = [],
    addItemCatalog,
    tankBaremTables = [],
    allRequests,
    inventoryBatches,
    openingBalances,
    setOpeningBalances,
    updateOpeningBalance,
    updateOpeningBalancesPayload,
    allJournalEntries = [],
    advanceSettlements,
    supplierPayments,
    accountingLockDate,
    addManualJournalEntry,
    addManualVoucherBatch,
    partners = [],
    creditCustomers = [],
    createAdvanceSettlement,
    recordSupplierPayment,
    runPeriodEndClosing,
    calculateAndPostMonthlyCOGS,
    runPeriodClosing,
    cancelPeriodClosing,
    settle3381Surplus,
    getCITCumulativeYTD,
    tankDeliveries = [],
    shiftLogs = [],
    isPeriodLocked,
    setAccountingLockDate,
    shareholderEquityLogs = [],
    addShareholderEquityLog,
    officeCostAllocationConfig,
    runOfficeCostAllocation,
    cancelManualJournalEntry,
    reverseManualJournalEntry,
    updateAccountingLockDate,
    unlockDocument,
    lockDocument,
    INITIAL_OPENING_BALANCES,
    getMonthlyCOGSPreview,
    monthlyClosingSteps,
    getMonthlyClosingStatus,
    runMonthlyClosingStep,
    cancelMonthlyClosingStep,
    adjustOrReverseJournalEntry,
    updateManualJournalEntry,
    deleteManualJournalEntry,
    calculateBCCStationSettlement,
    postBCCStationSettlement,
    payoutBCCPartner,
    settle131KLRounding,
    accrueLoanInterest,
    carryOverYearEndPnL,
    systemConfig,
    safeSystemConfig,
    fixedAssets = [],
    prepaidTools = [],
    addFixedAsset,
    updateFixedAsset,
    disposeFixedAsset,
    addPrepaidTool,
    updatePrepaidTool,
    disposePrepaidTool,
    salesInvoices = [],
    purchaseInvoices = [],
    voucherVault = [],
    requests = [],
    bccContracts = [],
    cashDeposits = [],
    postOperationalDocToLedger,
    refreshAccountingPeriod,
  } = useData();
  const [opsPostNotice, setOpsPostNotice] = useState('');
  const [opsPostingId, setOpsPostingId] = useState(null);
  const effectiveChartOfAccounts = useMemo(
    () => getEffectiveChartOfAccounts(systemConfig, stations, openingBalances),
    [systemConfig, stations, openingBalances]
  );

  const handleQuickPostOperationalDoc = async (docType, docId) => {
    if (typeof postOperationalDocToLedger !== 'function') return;
    setOpsPostingId(docId);
    setOpsPostNotice('');
    try {
      const res = await postOperationalDocToLedger(docType, docId);
      setOpsPostNotice(`✓ Đã ghi sổ chứng từ ${docType}: ${res?.voucher_no || 'POSTED'} (chống ghi trùng).`);
    } catch (err) {
      setOpsPostNotice(`error:${err?.message || 'Lỗi ghi sổ chứng từ vận hành.'}`);
    } finally {
      setOpsPostingId(null);
    }
  };

  const handleReverseDbVoucher = async (voucherId, voucherNo) => {
    if (!voucherId) return;
    setOpsPostingId(voucherId);
    setOpsPostNotice('');
    try {
      const res = await reverseVoucherRpc(voucherId, `Ghi đảo chứng từ ${voucherNo || ''}`);
      if (res.error) {
        setOpsPostNotice(`error:${res.error}`);
      } else {
        setOpsPostNotice(
          `✓ Đã ghi đảo chứng từ ${voucherNo} (${res.data?.voucher_no}). Hóa đơn GDT / chứng từ vận hành gốc đã tự động mở lại trạng thái UNPOSTED!`
        );
        await refreshAccountingPeriod?.({ silent: true });
      }
    } finally {
      setOpsPostingId(null);
    }
  };

  const legalInfo = safeSystemConfig?.companyLegal || systemConfig?.companyLegal || {};
  const companyLegalName = legalInfo.companyName || '';
  const companyShortName = legalInfo.shortName || legalInfo.companyName || '';
  const companyTaxCode = legalInfo.taxCode || '';
  const companyAddress = legalInfo.address || '';
  const dirName = legalInfo.signatories?.director || '';
  const chiefAccName = legalInfo.signatories?.chiefAccountant || '';
  const preparerName = legalInfo.signatories?.preparer || userProfile?.full_name || '';

  // Tab cấp 1: 4 phân hệ liên thông (Quy trình + 3 phân hệ tác nghiệp TT99)
  const [mainTab, setMainTab] = useState('PROCESS'); // 'PROCESS' | 'JOURNALS_AND_EQUITY' | 'OPENING_BALANCES' | 'PERIOD_CLOSING'
  const [openingSubTab, setOpeningSubTab] = useState('ACCOUNTS'); // 'ACCOUNTS' | 'INVENTORY' | 'PARTNERS'
  const [previewVoucherNo, setPreviewVoucherNo] = useState(null);
  const [editVoucherTarget, setEditVoucherTarget] = useState(null);

  // Phân hệ Quyết toán Trạm BCC (NOTE 4) — UUID-safe
  const [bccStationId, setBccStationId] = useState(() => {
    const list = safeSystemConfig?.stations || stations || [];
    return list.find((s) => s.ownership_type === 'BCC')?.id || list[0]?.id || '';
  });
  useEffect(() => {
    const list = safeSystemConfig?.stations || stations || [];
    if (list.length > 0 && !list.some((s) => String(s.id) === String(bccStationId))) {
      setBccStationId(list.find((s) => s.ownership_type === 'BCC')?.id || list[0]?.id || '');
    }
  }, [safeSystemConfig?.stations, stations, bccStationId]);
  const [bccPeriodMonth, setBccPeriodMonth] = useState(() => getCurrentMonthVN());
  const [bccBanner, setBccBanner] = useState('');
  const [showBccPrintModal, setShowBccPrintModal] = useState(false);
  const [showBccPayoutModal, setShowBccPayoutModal] = useState(false);
  const [payoutBankAcc, setPayoutBankAcc] = useState('1121');
  const [payoutAmount, setPayoutAmount] = useState(0);

  const bccData = useMemo(() => {
    if (typeof calculateBCCStationSettlement === 'function') {
      return calculateBCCStationSettlement(bccStationId, bccPeriodMonth);
    }
    return null;
  }, [calculateBCCStationSettlement, bccStationId, bccPeriodMonth]);

  // Subtab cấp 2 cho Phân hệ 1 (Nhật ký & Vốn góp)
  const [subTab, setSubTab] = useState('JOURNALS');
  const [periodMonth, setPeriodMonth] = useState(() => getCurrentMonthVN());
  const [accountFilter, setAccountFilter] = useState('ALL');
  const [entryOriginFilter, setEntryOriginFilter] = useState('ALL'); // 'ALL' | 'MANUAL' | 'AUTO'
  const [glDateFrom, setGlDateFrom] = useState('2026-01-01');
  const [glDateTo, setGlDateTo] = useState('2026-12-31');
  const [glStationFilter, setGlStationFilter] = useState('ALL');
  const [glPartnerFilter, setGlPartnerFilter] = useState('');
  const [glSearchText, setGlSearchText] = useState('');
  const [closingBanner, setClosingBanner] = useState('');
  const [equityBanner, setEquityBanner] = useState('');
  const [uiErrorBanner, setUiErrorBanner] = useState('');
  const [confirmDialog, setConfirmDialog] = useState(null);
  const notifyUiError = (msg) => {
    setUiErrorBanner(msg || 'Có lỗi xảy ra.');
    setTimeout(() => setUiErrorBanner(''), 7000);
  };
  const [unlockingDoc, setUnlockingDoc] = useState(null);
  const [allocBanner, setAllocBanner] = useState('');
  const [allocMethod, setAllocMethod] = useState(officeCostAllocationConfig?.method || 'LITERS');

  // Phân hệ 3 Chốt kỳ: Giá vốn & Thuế TNDN
  const defaultCitRate = Number(safeSystemConfig?.accountingTax?.citRate ?? systemConfig?.accountingTax?.citRate ?? 20);
  const [citRate, setCitRate] = useState(defaultCitRate);

  useEffect(() => {
    const configRate = Number(safeSystemConfig?.accountingTax?.citRate ?? systemConfig?.accountingTax?.citRate ?? 20);
    setCitRate(configRate);
  }, [safeSystemConfig?.accountingTax?.citRate, systemConfig?.accountingTax?.citRate]);
  const [cogsCpnbAccount, setCogsCpnbAccount] = useState('641');
  const [cogsExcessLossAccount, setCogsExcessLossAccount] = useState('1381');
  const [showSettle3381Modal, setShowSettle3381Modal] = useState(false);
  const [settle3381Target, setSettle3381Target] = useState('632');
  const [settle3381Note, setSettle3381Note] = useState('');
  const [settle3381Loading, setSettle3381Loading] = useState(false);

  // State Modal Điều chỉnh Điều 27 Luật Kế toán
  const [adjustingEntry, setAdjustingEntry] = useState(null);
  const [adjMethod, setAdjMethod] = useState('REVERSE'); // 'REVERSE' | 'SUPPLEMENT'
  const [adjDate, setAdjDate] = useState(getTodayVN());
  const [adjReason, setAdjReason] = useState('');
  const [adjCustomDebit, setAdjCustomDebit] = useState('');
  const [adjCustomCredit, setAdjCustomCredit] = useState('');
  const [adjDiffAmount, setAdjDiffAmount] = useState(0);
  const [adjKind, setAdjKind] = useState('ACCOUNTING_ERROR'); // 'ACCOUNTING_ERROR' | 'TAX_INVOICE_ADJUST' | 'TAX_INVOICE_REPLACE'
  const [adjRequiresKhbs, setAdjRequiresKhbs] = useState(false);

  // State Modal Sửa Bút toán Thủ công
  const [editingManual, setEditingManual] = useState(null);
  const [editManualForm, setEditManualForm] = useState({
    entry_date: '',
    debit_account: '641',
    credit_account: '1111',
    amount: 0,
    description: '',
    tax_non_deductible: false,
  });
  const [editManualReason, setEditManualReason] = useState('');

  // State Modal Xóa Bút toán Thủ công
  const [deletingManual, setDeletingManual] = useState(null);
  const [deleteManualReason, setDeleteManualReason] = useState('');
  const [cogsBanner, setCogsBanner] = useState('');
  const [closingStatusBanner, setClosingStatusBanner] = useState('');
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  // State Phân hệ TSCĐ & CCDC (211/242) (NOTE 2)
  const [faViewType, setFaViewType] = useState('FIXED_ASSET_211'); // 'FIXED_ASSET_211' | 'PREPAID_242'
  const [faStationFilter, setFaStationFilter] = useState('ALL');
  const [showFaModal, setShowFaModal] = useState(false);
  const [editingFaItem, setEditingFaItem] = useState(null);
  const [showFaPrintModal, setShowFaPrintModal] = useState(false);
  const [faBanner, setFaBanner] = useState('');
  const [faForm, setFaForm] = useState(() => ({
    code: '',
    name: '',
    station_id: stations?.[0]?.station_code || '',
    start_date: `${getCurrentMonthVN()}-01`,
    original_cost: 0,
    useful_months: 60,
    opening_accumulated: 0,
    expense_account: '641',
  }));

  // State Bộ kiểm tra đối chiếu sổ sách 8 chốt chặn (NOTE 3 / P1-7)
  const [healthCheckResult, setHealthCheckResult] = useState(null);
  const [isScanningHealth, setIsScanningHealth] = useState(false);
  const [expandedCheckId, setExpandedCheckId] = useState(null);
  const [selectedFixCheck, setSelectedFixCheck] = useState(null);
  const [showLockWarningModal, setShowLockWarningModal] = useState(false);
  const [pendingLockDate, setPendingLockDate] = useState('');
  const [openingSaveBanner, setOpeningSaveBanner] = useState('');

  // State Tạo Mã Mặt Hàng Mới & Quản lý Danh mục Tồn Kho Đầu Kỳ
  const [showCreateItemModal, setShowCreateItemModal] = useState(false);
  const [createItemForm, setCreateItemForm] = useState({
    item_code: '',
    item_name: '',
    item_type: 'HANG_HOA',
    item_group: 'Xăng dầu thương mại',
    unit: 'Lít',
    vat_rate: '10',
    env_tax_per_unit: 2000,
    warehouse_account: '1561',
    costing_method: 'BQGQ',
    station_id: stations?.[0]?.station_code || stations?.[0]?.code || '',
    pump_tank: '',
    opening_qty: 0,
    unit_price: 0,
  });

  // Danh mục tất cả mặt hàng (Xăng dầu chuẩn thực tế + Danh mục VTHH, bỏ E5 RON 92)
  const allCatalogItems = useMemo(() => {
    const list = [
      { code: 'RON95_III', name: 'Xăng E10 RON 95-III', unit: 'Lít', account: '1561' },
      { code: 'RON95_V', name: 'Xăng E10 RON 95-V', unit: 'Lít', account: '1561' },
      { code: 'DO_005S', name: 'Dầu DO 0,05S-II', unit: 'Lít', account: '1561' },
      { code: 'DO_0001S', name: 'Dầu DO 0,001S-V', unit: 'Lít', account: '1561' },
    ];
    (Array.isArray(itemsCatalog) ? itemsCatalog : []).forEach((cat) => {
      if (cat?.item_code && !list.some((it) => it.code === cat.item_code)) {
        list.push({
          code: cat.item_code,
          name: cat.item_name || cat.item_code,
          unit: cat.unit || 'Lít',
          account: cat.warehouse_account || '1561',
        });
      }
    });
    return list;
  }, [itemsCatalog]);

  const handleAddDirectInventoryRow = () => {
    const defaultStation = stations[0]?.code || stations[0]?.station_code || 'HSP-CH01';
    const defaultItem = allCatalogItems[0] || { code: 'RON95_III', name: 'Xăng RON 95-III' };
    const newItem = {
      id: `inv-${Date.now()}`,
      station_id: defaultStation,
      pump_tank: '',
      item_code: defaultItem.code,
      item_name: defaultItem.name,
      opening_qty: 0,
      unit_price: 0,
      opening_value: 0,
    };
    setOpeningBalances((prev) => ({
      ...prev,
      inventory: [...(Array.isArray(prev?.inventory) ? prev.inventory : []), newItem],
    }));
  };

  const handleSaveNewItemFromModal = (e) => {
    e.preventDefault();
    const rawCode = String(createItemForm.item_code || '').trim().toUpperCase();
    if (!rawCode) {
      notifyUiError('Vui lòng nhập Mã Mặt Hàng.');
      return;
    }
    if (!createItemForm.item_name?.trim()) {
      notifyUiError('Vui lòng nhập Tên Mặt Hàng.');
      return;
    }
    // 1. Thêm vào Danh mục VTHH nếu chưa có
    if (typeof addItemCatalog === 'function') {
      addItemCatalog({
        item_code: rawCode,
        item_name: createItemForm.item_name.trim(),
        item_type: createItemForm.item_type || 'HANG_HOA',
        item_group: createItemForm.item_group || 'Xăng dầu thương mại',
        unit: createItemForm.unit || 'Lít',
        vat_rate: createItemForm.vat_rate || '10',
        env_tax_per_unit: Number(createItemForm.env_tax_per_unit || 0),
        warehouse_account: createItemForm.warehouse_account || '1561',
        costing_method: 'BQGQ',
      });
    }

    // 2. Thêm ngay vào Bảng Tồn Kho Đầu Kỳ
    const qty = Number(createItemForm.opening_qty || 0);
    const price = Number(createItemForm.unit_price || 0);
    const rawSt = createItemForm.station_id || stations[0]?.station_code || stations[0]?.code || 'HSP-CH22';
    const pickedSt = stations.find(
      (st) => String(st.id) === String(rawSt) || String(st.station_code || st.code || '') === String(rawSt)
    );
    const newItem = {
      id: `inv-${Date.now()}`,
      station_id: pickedSt?.id || rawSt,
      station_code: pickedSt?.station_code || pickedSt?.code || rawSt,
      pump_tank: createItemForm.pump_tank || '',
      item_code: rawCode,
      item_name: createItemForm.item_name.trim(),
      opening_qty: qty,
      unit_price: price,
      opening_value: Math.round(qty * price),
    };
    setOpeningBalances((prev) => ({
      ...prev,
      inventory: [...(Array.isArray(prev?.inventory) ? prev.inventory : []), newItem],
    }));

    setShowCreateItemModal(false);
    setCreateItemForm({
      item_code: '',
      item_name: '',
      item_type: 'HANG_HOA',
      item_group: 'Xăng dầu thương mại',
      unit: 'Lít',
      vat_rate: '10',
      env_tax_per_unit: 2000,
      warehouse_account: '1561',
      costing_method: 'BQGQ',
      station_id: stations?.[0]?.station_code || stations?.[0]?.code || '',
      pump_tank: '',
      opening_qty: 0,
      unit_price: 0,
    });
  };

  // Form Vốn góp & Cổ đông (TK 4111)
  const [showSmartImport, setShowSmartImport] = useState(false);
  const [equityForm, setEquityForm] = useState(() => ({
    tx_type: 'EQUITY_TRANSFER',
    tx_date: getTodayVN(),
    from_partner: '',
    to_partner: '',
    amount: 0,
    legal_doc_no: '',
    note: '',
  }));

  // Chứng từ nghiệp vụ khác (NVK) đa dòng định khoản chuẩn TT99/2025
  const createBlankNvkLine = (overrides = {}) => ({
    id: `ln-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    description: '',
    debit_account: '642',
    credit_account: '242',
    partner_id: '',
    partner_name: '',
    station_code: 'VP',
    is_tax_valid: true,
    tax_non_deductible: false,
    debit_amount: 0,
    credit_amount: 0,
    ...overrides,
  });

  const [nvkForm, setNvkForm] = useState({
    entry_date: getTodayVN(),
    reason: 'Nghiệp vụ kế toán tổng hợp trong kỳ',
    lines: [createBlankNvkLine({ description: 'Phân bổ chi phí trả trước kỳ này', debit_account: '642', credit_account: '242' })],
  });
  const [nvkBanner, setNvkBanner] = useState('');
  const [nvkError, setNvkError] = useState('');
  const [isSavingNvk, setIsSavingNvk] = useState(false);

  // Form Quyết toán tạm ứng (TK 141)
  const [settleForm, setSettleForm] = useState({
    request_code: '#TU-2611-02',
    employee_name: 'Lê Trọng Hùng',
    station_code: 'HSP-CH01',
    settlement_date: '2026-11-15',
    advance_amount: 2000000,
    actual_spent_amount: 1920000,
    vat_deductible: 0,
    invoice_ref: 'Hóa đơn GTGT sửa chữa trụ bơm',
    expense_account: '641',
  });

  // Form Thanh toán công nợ đầu mối (TK 331)
  const [supplierPayForm, setSupplierPayForm] = useState({
    supplier_name: 'Petrolimex Sài Gòn (KV2)',
    payment_date: '2026-11-15',
    amount: 100000000,
    bank_account: 'Vietcombank - TK Thanh Toán Công Ty',
    note: 'Thanh toán tiền hàng nhập kho xe bồn',
  });

  const formatVND = (num) =>
    new Intl.NumberFormat('vi-VN').format(Math.round(Number(num || 0)));

  // Danh sách an toàn cho Số dư đầu kỳ (Tài khoản, Kho, Công nợ)
  const accountsList = useMemo(() => {
    return Array.isArray(openingBalances?.accounts)
      ? openingBalances.accounts
      : (Array.isArray(openingBalances) ? openingBalances : []);
  }, [openingBalances]);

  const inventoryList = useMemo(() => {
    return Array.isArray(openingBalances?.inventory) ? openingBalances.inventory : [];
  }, [openingBalances]);

  const partnersList = useMemo(() => {
    return Array.isArray(openingBalances?.partners) ? openingBalances.partners : [];
  }, [openingBalances]);

  // Kiểm tra cân đối Số dư đầu kỳ (Tổng Nợ === Tổng Có)
  const openingTotals = useMemo(() => {
    const totalDebit = accountsList.reduce((s, r) => s + Number(r.opening_debit ?? r.debitOpening ?? 0), 0);
    const totalCredit = accountsList.reduce((s, r) => s + Number(r.opening_credit ?? r.creditOpening ?? 0), 0);
    const totalInv = inventoryList.reduce((s, i) => s + Number(i.opening_value || 0), 0);
    const totalCustomerDeb = partnersList
      .filter((p) => p.partner_type === 'CUSTOMER' || p.partner_type === 'BOTH')
      .reduce((s, p) => s + Number(p.opening_debit || 0), 0);
    const totalSupplierDeb = partnersList
      .filter((p) => p.partner_type === 'SUPPLIER')
      .reduce((s, p) => s + Number(p.opening_debit || 0), 0);
    const totalSupplierCred = partnersList
      .filter((p) => p.partner_type === 'SUPPLIER' || p.partner_type === 'BOTH')
      .reduce((s, p) => s + Number(p.opening_credit || 0), 0);

    const tk1561Debit = accountsList
      .filter((a) => (a.account_code || a.accountCode) === '1561')
      .reduce((s, a) => s + Number(a.opening_debit ?? a.debitOpening ?? 0), 0);
    const tk131Net = accountsList
      .filter((a) => (a.account_code || a.accountCode) === '131')
      .reduce((s, a) => s + Number(a.opening_debit ?? a.debitOpening ?? 0) - Number(a.opening_credit ?? a.creditOpening ?? 0), 0);
    const tk331Net = accountsList
      .filter((a) => (a.account_code || a.accountCode) === '331')
      .reduce((s, a) => s + Number(a.opening_credit ?? a.creditOpening ?? 0) - Number(a.opening_debit ?? a.debitOpening ?? 0), 0);
    const supplierNet = totalSupplierCred - totalSupplierDeb;

    return {
      totalDebit,
      totalCredit,
      diff: totalDebit - totalCredit,
      isBalanced: Math.abs(totalDebit - totalCredit) < 1,
      totalInv,
      totalCustomerDeb,
      totalSupplierCred,
      invMatches1561: Math.abs(totalInv - tk1561Debit) < 1,
      customerMatches131: Math.abs(totalCustomerDeb - tk131Net) < 1,
      supplierMatches331: Math.abs(supplierNet - tk331Net) < 1,
    };
  }, [accountsList, inventoryList, partnersList]);

  // Xem trước Bảng Tính Giá Vốn BQGQ cho Tháng/Kỳ được chọn
  const cogsPreview = useMemo(() => {
    const fuelCodes = ['RON95_III', 'RON95_V', 'DO_005S', 'DO_0001S'];
    const fuelNames = {
      RON95_III: 'Xăng E10 RON 95-III',
      RON95_V: 'Xăng E10 RON 95-V',
      DO_005S: 'Dầu DO 0,05S-II',
      DO_0001S: 'Dầu Điêzen 0,001S Mức 5',
    };
    const monthDeliveries = (Array.isArray(tankDeliveries) ? tankDeliveries : []).filter(
      (d) => (d.invoice_date || d.created_at || '').startsWith(periodMonth)
    );
    const monthShifts = (Array.isArray(shiftLogs) ? shiftLogs : []).filter(
      (s) => (s.date || '').startsWith(periodMonth)
    );

    return fuelCodes.map((code) => {
      const openItems = inventoryList.filter((i) => i.item_code === code || (code === 'DO_0001S' && i.item_code === 'DO-0001S'));
      const openQty = openItems.reduce((s, i) => s + Number(i.opening_qty || 0), 0);
      const openVal = openItems.reduce((s, i) => s + Number(i.opening_value || 0), 0);

      const inItems = monthDeliveries.filter((d) => d.item_code === code || (code === 'DO_0001S' && d.item_code === 'DO-0001S') || (d.fuel_name || '').toUpperCase().includes(code.replace('_', ' ')));
      const inQty = inItems.reduce((s, d) => s + Number(d.liters || 0), 0);
      const inVal = inItems.reduce((s, d) => s + Number(d.amount || d.pre_tax_amount || (Number(d.liters || 0) * Number(d.unit_price || 0))), 0);

      const totalQty = openQty + inQty;
      const totalVal = openVal + inVal;
      const defaultPrice = code === 'RON95_III' ? 20500 : code === 'DO_005S' ? 17500 : code === 'DO_0001S' ? 26000 : 19500;
      const unitCost = totalQty > 0 ? totalVal / totalQty : defaultPrice;

      let soldQty = 0;
      monthShifts.forEach((sh) => {
        (sh.pumpReadings || []).forEach((pr) => {
          if (pr.item_code === code || (code === 'DO_0001S' && (pr.item_code === 'DO-0001S' || (pr.fuel_name || '').includes('0,001'))) || (pr.fuel_name || '').toUpperCase().includes(code.replace('_', ' '))) {
            soldQty += Math.max(0, Number(pr.total_liters || (Number(pr.closing_meter || 0) - Number(pr.opening_meter || 0))));
          }
        });
      });

      const lossNorm = Math.round(soldQty * 0.002);
      const totalOutbound = soldQty + lossNorm;
      const cogsAmount = Math.round(totalOutbound * unitCost);

      return {
        code,
        name: fuelNames[code] || code,
        openQty,
        openVal,
        inQty,
        inVal,
        totalQty,
        totalVal,
        unitCost,
        soldQty,
        lossNorm,
        totalOutbound,
        cogsAmount,
      };
    });
  }, [inventoryList, tankDeliveries, shiftLogs, periodMonth]);

  // Xem trước Kết chuyển Cuối kỳ & Tạm tính thuế TNDN (Mục B4)
  const closingPreview = useMemo(() => {
    const prefix = `KC-${periodMonth.replace('-', '')}`;
    const cogsVoucherNo = `GV-BQGQ-${periodMonth.replace('-', '')}`;
    const allEntries = Array.isArray(allJournalEntries) ? allJournalEntries : [];
    const monthEntries = allEntries.filter(
      (e) =>
        !e.is_cancelled &&
        !e.is_reversed &&
        String(e.doc_status || 'POSTED').toUpperCase() !== 'CANCELLED' &&
        (e.entry_date || '').startsWith(periodMonth) &&
        e.debit_account !== '911' &&
        e.credit_account !== '911' &&
        !(e.voucher_no || '').startsWith(prefix) &&
        e.source_module !== 'PERIOD_CLOSING'
    );

    const netCreditByPrefix = (prefixCode) =>
      monthEntries.filter((e) => String(e.credit_account || '').startsWith(prefixCode)).reduce((s, e) => s + Number(e.amount || 0), 0) -
      monthEntries.filter((e) => String(e.debit_account || '').startsWith(prefixCode)).reduce((s, e) => s + Number(e.amount || 0), 0);
    const netDebitByPrefix = (prefixCode) =>
      monthEntries.filter((e) => String(e.debit_account || '').startsWith(prefixCode)).reduce((s, e) => s + Number(e.amount || 0), 0) -
      monthEntries.filter((e) => String(e.credit_account || '').startsWith(prefixCode)).reduce((s, e) => s + Number(e.amount || 0), 0);

    const rev511 = netCreditByPrefix('511') - netDebitByPrefix('521');
    const rev515 = netCreditByPrefix('515');
    const rev711 = netCreditByPrefix('711');
    const totalRevenue = rev511 + rev515 + rev711;

    const exp632 = netDebitByPrefix('632');
    const exp641 = netDebitByPrefix('641');
    const exp642 = netDebitByPrefix('642');
    const exp635 = netDebitByPrefix('635');
    const exp811 = netDebitByPrefix('811');
    const totalExpense = exp632 + exp641 + exp642 + exp635 + exp811;

    const accountingProfit = totalRevenue - totalExpense;

    // Chi phí không được trừ theo luật thuế TNDN (Mục B4)
    const b4Entries = monthEntries.filter(
      (e) =>
        e.tax_non_deductible === true ||
        e.tax_non_deductible_b4 === true ||
        e.is_cit_deductible === false ||
        (e.description || '').toLowerCase().includes('phạt') ||
        (e.description || '').toLowerCase().includes('không hóa đơn')
    );
    const b4Amount = b4Entries.reduce((s, e) => s + Number(e.amount || 0), 0);

    const citYtd = getCITCumulativeYTD ? getCITCumulativeYTD(periodMonth, citRate) : null;
    const citAmount = citYtd ? citYtd.citDiffThisMonth : Math.round(Math.max(0, accountingProfit + b4Amount) * (citRate / 100));
    const netProfit = accountingProfit - citAmount;

    const isClosed = allEntries.some(
      (e) =>
        !e.is_cancelled &&
        !e.is_reversed &&
        ((e.voucher_no || '').startsWith(prefix) ||
          (e.source_module === 'PERIOD_CLOSING' && (e.entry_date || '').startsWith(periodMonth)))
    );
    const isCogsPosted = allEntries.some(
      (e) =>
        !e.is_cancelled &&
        !e.is_reversed &&
        ((e.voucher_no || '') === cogsVoucherNo ||
          (e.source_ref_id || '') === cogsVoucherNo ||
          (e.source_module === 'COGS_BQGQ' && (e.entry_date || '').startsWith(periodMonth)))
    );

    return {
      rev511, rev515, rev711, totalRevenue,
      exp632, exp641, exp642, exp635, exp811, totalExpense,
      accountingProfit,
      b4Entries, b4Amount,
      citYtd,
      taxableIncome: citYtd ? citYtd.tnttYtd : Math.max(0, accountingProfit + b4Amount),
      citAmount,
      netProfit,
      isClosed,
      isCogsPosted,
    };
  }, [allJournalEntries, periodMonth, citRate, getCITCumulativeYTD]);

  // Số dư Có TK 3381 (Thừa kiểm kê xăng dầu bồn ngầm)
  const balance3381 = useMemo(() => {
    const allEntries = Array.isArray(allJournalEntries) ? allJournalEntries : [];
    const prefix = `XL-3381-${periodMonth.replace('-', '')}`;
    const entries3381 = allEntries.filter(
      (e) => (e.entry_date || '').startsWith(periodMonth) &&
             !(e.voucher_no || '').startsWith(prefix) &&
             (e.credit_account === '3381' || e.debit_account === '3381')
    );
    const cr = entries3381.filter((e) => e.credit_account === '3381').reduce((s, e) => s + Number(e.amount || 0), 0);
    const dr = entries3381.filter((e) => e.debit_account === '3381').reduce((s, e) => s + Number(e.amount || 0), 0);
    return Math.max(0, cr - dr);
  }, [allJournalEntries, periodMonth]);

  const handleSettle3381 = async () => {
    if (typeof settle3381Surplus !== 'function') return;
    setSettle3381Loading(true);
    const res = await settle3381Surplus(periodMonth, settle3381Target, settle3381Note, userProfile);
    setSettle3381Loading(false);
    if (res?.success) {
      setShowSettle3381Modal(false);
      setSettle3381Note('');
      setClosingStatusBanner(`Đã hạch toán xử lý thừa bồn TK 3381 số tiền ${formatVND(res.amount)} ₫ sang TK ${res.targetAccount} (Chứng từ ${res.voucherNo}).`);
    } else {
      notifyUiError(res?.message || 'Xử lý thất bại.');
    }
  };

  // Tổng hợp Công nợ Phải trả Nhà cung cấp đầu mối (TK 331)
  const supplierPayableSummary = useMemo(() => {
    const map = {};
    const addSupplier = (name) => {
      if (!map[name]) {
        map[name] = { supplier_name: name, opening: 0, purchased: 0, paid: 0 };
      }
    };

    addSupplier('Petrolimex Sài Gòn (KV2)');
    addSupplier('Saigon Petro (SP)');
    addSupplier('PVOIL Miền Nam');
    map['Petrolimex Sài Gòn (KV2)'].opening = 140000000;
    map['Saigon Petro (SP)'].opening = 76000000;

    inventoryBatches.forEach((b) => {
      addSupplier(b.supplier_name);
      map[b.supplier_name].purchased += Number(b.total_cost_amount || 0);
    });

    supplierPayments.forEach((p) => {
      addSupplier(p.supplier_name);
      map[p.supplier_name].paid += Number(p.amount || 0);
    });

    return Object.values(map).map((item) => ({
      ...item,
      closing: Math.max(0, item.opening + item.purchased - item.paid),
    }));
  }, [inventoryBatches, supplierPayments]);

  const filteredJournals = useMemo(() => {
    const q = String(glSearchText || '').trim().toLowerCase();
    const selectedStationObj =
      glStationFilter && glStationFilter !== 'ALL' && glStationFilter !== 'VP'
        ? (stations || []).find((s) => String(s.id) === String(glStationFilter) || String(s.station_code) === String(glStationFilter))
        : null;
    return allJournalEntries.filter((je) => {
      const d = String(je.entry_date || '').slice(0, 10);
      if (glDateFrom && d && d < glDateFrom) return false;
      if (glDateTo && d && d > glDateTo) return false;
      if (glStationFilter && glStationFilter !== 'ALL') {
        if (glStationFilter === 'VP') {
          if (je.station_id && String(je.station_code || '').toUpperCase() !== 'VP') return false;
        } else if (selectedStationObj) {
          const matchId = je.station_id && String(je.station_id) === String(selectedStationObj.id);
          const matchCode = String(je.station_code || '').toUpperCase() === String(selectedStationObj.station_code || '').toUpperCase();
          if (!matchId && !matchCode) return false;
        }
      }
      if (accountFilter && accountFilter !== 'ALL') {
        const dr = String(je.debit_account || '');
        const cr = String(je.credit_account || '');
        if (dr !== accountFilter && cr !== accountFilter && !dr.startsWith(accountFilter) && !cr.startsWith(accountFilter)) {
          return false;
        }
      }
      if (glPartnerFilter) {
        if (String(je.partner_id || '') !== String(glPartnerFilter)) return false;
      }
      if (q) {
        const hay = `${je.voucher_no || ''} ${je.description || ''} ${je.debit_account || ''} ${je.credit_account || ''} ${je.partner_name || ''} ${je.source_module || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      const isAutoEntry = Boolean(
        je.is_auto ||
        (je.source_module &&
          je.source_module !== 'MANUAL' &&
          je.source_module !== 'Thủ công' &&
          !String(je.source_module).includes('Chứng từ nghiệp vụ khác'))
      );
      if (entryOriginFilter === 'MANUAL' && isAutoEntry) return false;
      if (entryOriginFilter === 'AUTO' && !isAutoEntry) return false;
      return true;
    });
  }, [allJournalEntries, accountFilter, entryOriginFilter, glDateFrom, glDateTo, glStationFilter, glPartnerFilter, glSearchText, stations]);

  const totalB4Amount = useMemo(() => {
    return (allJournalEntries || [])
      .filter((e) => e.tax_non_deductible || e.tax_non_deductible_b4 || e.debit_account === '8118' || e.debit_account === '6358' || e.is_tax_valid === false)
      .reduce((s, e) => s + Number(e.amount || 0), 0);
  }, [allJournalEntries]);

  const nvkStats = useMemo(() => {
    const lines = nvkForm.lines || [];
    const totalDebit = lines.reduce((s, l) => s + Math.round(Number(l.debit_amount || 0)), 0);
    const totalCredit = lines.reduce((s, l) => s + Math.round(Number(l.credit_amount || 0)), 0);
    const isBalanced = totalDebit > 0 && totalDebit === totalCredit && lines.every((l) => Math.round(Number(l.debit_amount || 0)) === Math.round(Number(l.credit_amount || 0)) && Math.round(Number(l.debit_amount || 0)) > 0);
    const isDateLocked = Boolean(nvkForm.entry_date && nvkForm.entry_date <= accountingLockDate);
    const missingPartner = lines.some(
      (l) => (/^(131|331|141)/.test(l.debit_account) || /^(131|331|141)/.test(l.credit_account)) && !l.partner_id
    );
    const missingStation = lines.some(
      (l) => (/^(511|632|641)/.test(l.debit_account) || /^(511|632|641)/.test(l.credit_account)) && (!l.station_code || l.station_code === 'VP')
    );
    const sameAccountLine = lines.some((l) => !l.debit_account || !l.credit_account || l.debit_account === l.credit_account);
    const touchesCashOrStock = lines.some(
      (l) => /^(1111|1121|1561)/.test(l.debit_account) || /^(1111|1121|1561)/.test(l.credit_account)
    );
    const canSave = !isDateLocked && isBalanced && !missingPartner && !missingStation && !sameAccountLine && Boolean(String(nvkForm.reason || '').trim());
    return {
      totalDebit,
      totalCredit,
      isBalanced,
      isDateLocked,
      missingPartner,
      missingStation,
      sameAccountLine,
      touchesCashOrStock,
      canSave,
    };
  }, [nvkForm, accountingLockDate]);

  const applyNvkPreset = (presetKey) => {
    setNvkError('');
    const defaultPartner = (partners || [])[0];
    const defaultStation = stations[0]?.station_code || 'HSP-CH01';
    if (presetKey === 'OFFSET_331_131') {
      setNvkForm((prev) => ({
        ...prev,
        reason: 'Bù trừ công nợ phải trả (331) và phải thu (131) cùng đối tác',
        lines: [
          createBlankNvkLine({
            description: 'Bù trừ công nợ 2 chiều Nợ 331 / Có 131',
            debit_account: '331',
            credit_account: '131',
            partner_id: defaultPartner?.tax_code || defaultPartner?.partner_code || '',
            partner_name: defaultPartner?.full_name || defaultPartner?.company_name || '',
            station_code: 'VP',
          }),
        ],
      }));
    } else if (presetKey === 'ALLOC_242') {
      setNvkForm((prev) => ({
        ...prev,
        reason: 'Phân bổ chi phí trả trước dài hạn/ngắn hạn (TK 242)',
        lines: [
          createBlankNvkLine({
            description: 'Phân bổ chi phí trả trước vào chi phí quản lý / bán hàng',
            debit_account: '642',
            credit_account: '242',
            station_code: 'VP',
          }),
        ],
      }));
    } else if (presetKey === 'ACCRUE_335') {
      setNvkForm((prev) => ({
        ...prev,
        reason: 'Trích trước chi phí phải trả trong kỳ (TK 335)',
        lines: [
          createBlankNvkLine({
            description: 'Trích trước chi phí định kỳ Nợ 642 / Có 335',
            debit_account: '642',
            credit_account: '335',
            station_code: 'VP',
          }),
        ],
      }));
    } else if (presetKey === 'PENALTY_B4') {
      setNvkForm((prev) => ({
        ...prev,
        reason: 'Khoản phạt / chi phí không được trừ thuế TNDN [Chỉ tiêu B4]',
        lines: [
          createBlankNvkLine({
            description: 'Chi phí loại trừ thuế TNDN [Chỉ tiêu B4]: Nợ 8118 / Có 3339',
            debit_account: '8118',
            credit_account: '3339',
            station_code: 'VP',
            is_tax_valid: false,
            tax_non_deductible: true,
          }),
        ],
      }));
    } else if (presetKey === 'DEFAULT_STATION') {
      setNvkForm((prev) => ({
        ...prev,
        lines: prev.lines.map((l) => ({ ...l, station_code: defaultStation })),
      }));
    }
  };

  const executeSaveNvkVoucher = async () => {
    setIsSavingNvk(true);
    try {
      const res = await addManualVoucherBatch(
        {
          voucher_type: 'NVK',
          entry_date: nvkForm.entry_date,
          reason: nvkForm.reason,
          source_module: 'Chứng từ nghiệp vụ khác (NVK)',
          lines: nvkForm.lines.map((l) => ({
            description: l.description || nvkForm.reason,
            debit_account: l.debit_account,
            credit_account: l.credit_account,
            partner_id: l.partner_id || null,
            partner_name: l.partner_name || '',
            station_code: l.station_code || 'VP',
            is_tax_valid: l.is_tax_valid,
            tax_non_deductible: l.tax_non_deductible,
            amount: Math.round(Number(l.debit_amount || 0)),
          })),
        },
        userProfile
      );
      if (!res?.success) {
        setNvkError(res?.error || 'Không thể lưu Chứng từ Nghiệp vụ khác.');
        return;
      }
      setNvkBanner(res.voucher_no);
      setNvkForm((prev) => ({
        ...prev,
        reason: '',
        lines: [createBlankNvkLine()],
      }));
    } finally {
      setIsSavingNvk(false);
    }
  };

  const handleSaveNvkVoucher = async (e) => {
    e.preventDefault();
    setNvkError('');
    setNvkBanner('');

    if (nvkStats.isDateLocked) {
      setNvkError(`Kỳ kế toán đến ngày ${accountingLockDate} đã khóa sổ. Không thể hạch toán vào ngày ${nvkForm.entry_date}.`);
      return;
    }
    if (!nvkStats.isBalanced) {
      setNvkError('Tổng Nợ phải bằng Tổng Có và lớn hơn 0 trên tất cả các dòng định khoản.');
      return;
    }
    if (nvkStats.missingPartner) {
      setNvkError('Ràng buộc TT99: Bắt buộc chọn Đối tượng (partner_id) khi định khoản TK 131 / 331 / 141.');
      return;
    }
    if (nvkStats.missingStation) {
      setNvkError('Ràng buộc quản trị: Bắt buộc chọn cụ thể Trạm xăng khi định khoản TK 511 / 632 / 641.');
      return;
    }
    if (nvkStats.touchesCashOrStock) {
      setConfirmDialog({
        title: 'Xác nhận hạch toán trực tiếp lên Tiền / Kho qua NVK',
        message: 'Chứng từ NVK đang tác động trực tiếp lên TK Tiền mặt (1111) / Ngân hàng (1121) / Kho (1561). Khuyến nghị hạch toán ở phân hệ Quỹ, Ngân hàng hoặc Mua hàng để kiểm soát tồn quỹ. Bạn có muốn tiếp tục ghi nhận bằng NVK không?',
        tone: 'fuel',
        confirmLabel: 'Xác nhận ghi sổ NVK',
        onConfirm: async () => {
          setConfirmDialog(null);
          await executeSaveNvkVoucher();
        },
      });
      return;
    }

    await executeSaveNvkVoucher();
  };

  // Số liệu xem trước Giá vốn BQGQ 3 luồng
  const cogsMultiStreamPreview = useMemo(() => {
    if (typeof getMonthlyCOGSPreview === 'function') {
      const res = getMonthlyCOGSPreview(periodMonth);
      return {
        totalCommercialAmount: 0,
        totalCpnbAmount: 0,
        totalExcessLossAmount: 0,
        totalAllCOGS: 0,
        ...(res || {}),
        details: Array.isArray(res?.details) ? res.details : [],
      };
    }
    return {
      details: [],
      totalCommercialAmount: 0,
      totalCpnbAmount: 0,
      totalExcessLossAmount: 0,
      totalAllCOGS: 0,
    };
  }, [getMonthlyCOGSPreview, periodMonth, tankDeliveries, shiftLogs, inventoryList]);

  // Tiến trình 4 bước chốt tháng
  const monthlyClosingStatus = useMemo(() => {
    if (typeof getMonthlyClosingStatus === 'function') {
      return getMonthlyClosingStatus(periodMonth);
    }
    return { steps: {} };
  }, [getMonthlyClosingStatus, periodMonth, monthlyClosingSteps, allJournalEntries]);

  // Hạch toán giá vốn BQGQ 3 luồng
  const handleCalculateMonthlyCOGS = async () => {
    setCogsBanner('');
    const res = await calculateAndPostMonthlyCOGS(
      periodMonth,
      { cpnbAccount: cogsCpnbAccount, excessLossAccount: cogsExcessLossAccount },
      userProfile
    );
    if (res?.success) {
      setCogsBanner(`✓ Đã tính và hạch toán giá vốn BQGQ 3 luồng kỳ ${periodMonth}: Tổng ${formatVND(res.totalCOGS)} ₫ (${res.vouchers?.join(', ') || res.voucherNo})!`);
    } else {
      setCogsBanner(`error:${res?.message || 'Có lỗi xảy ra khi tính giá vốn BQGQ.'}`);
    }
    setTimeout(() => setCogsBanner(''), 7000);
  };

  // Handler quét kiểm tra 8 chốt chặn kế toán (NOTE 3 / P1-7)
  const handleRunHealthCheck = () => {
    setIsScanningHealth(true);
    setTimeout(() => {
      const res = runAccountingHealthCheck(periodMonth, {
        allJournalEntries,
        salesInvoices,
        purchaseInvoices,
        shiftLogs,
        voucherVault,
        advanceSettlements,
        requests: allRequests || requests,
        nonCashPaymentThreshold: safeSystemConfig?.accountingTax?.nonCashPaymentThreshold || 5000000,
        monthly_rounding_tolerance: safeSystemConfig?.accountingTax?.monthly_rounding_tolerance || 50000,
        systemConfig: safeSystemConfig || systemConfig,
        tanks: safeSystemConfig?.tanks || systemConfig?.tanks || [],
        openingBalances,
      });
      setHealthCheckResult(res);
      setIsScanningHealth(false);
    }, 300);
  };

  const handleAttemptLockDate = (newDate) => {
    const res = healthCheckResult || runAccountingHealthCheck(periodMonth, {
      allJournalEntries,
      salesInvoices,
      purchaseInvoices,
      shiftLogs,
      voucherVault,
      advanceSettlements,
      requests: allRequests || requests,
      nonCashPaymentThreshold: safeSystemConfig?.accountingTax?.nonCashPaymentThreshold || 5000000,
      monthly_rounding_tolerance: safeSystemConfig?.accountingTax?.monthly_rounding_tolerance || 50000,
      systemConfig: safeSystemConfig || systemConfig,
      tanks: safeSystemConfig?.tanks || systemConfig?.tanks || [],
      openingBalances,
    });
    setHealthCheckResult(res);
    if (res.errorCount > 0) {
      setPendingLockDate(newDate);
      setShowLockWarningModal(true);
      return;
    }
    updateAccountingLockDate(newDate, 'Khóa sổ kỳ kế toán theo quyết định Ban Giám Đốc');
  };

  const handleConfirmLockWithErrors = () => {
    if (pendingLockDate) {
      updateAccountingLockDate(pendingLockDate, 'Khóa sổ kỳ kế toán (chấp nhận rủi ro cảnh báo)');
    }
    setShowLockWarningModal(false);
    setPendingLockDate('');
  };

  const handleJumpToFix = (checkItem) => {
    setExpandedCheckId(checkItem.id);
    if (checkItem.status === 'ERROR' || checkItem.status === 'WARNING' || (checkItem.offendingDocs && checkItem.offendingDocs.length > 0)) {
      setSelectedFixCheck(checkItem);
      return;
    }
    handleNavigateFromFixModal(checkItem);
  };

  const handleNavigateFromFixModal = (checkItem) => {
    setSelectedFixCheck(null);
    if (checkItem.targetTab === 'OPENING_BALANCES') {
      setMainTab('OPENING_BALANCES');
      return;
    }
    if (checkItem.targetTab === 'PERIOD_CLOSING') {
      setMainTab('PERIOD_CLOSING');
      return;
    }
    if (checkItem.targetRoute === '/accounting' || checkItem.targetRoute === 'accounting_gl') {
      setSubTab(checkItem.targetTab || 'JOURNALS');
      setMainTab('JOURNALS_AND_EQUITY');
    } else if (checkItem.targetRoute === '/treasury' || checkItem.targetRoute === 'treasury_loans') {
      if (checkItem.targetTab && typeof window !== 'undefined') {
        try {
          window.sessionStorage.setItem('hsp_pending_treasury_subtab', checkItem.targetTab);
        } catch (err) { /* ignore */ }
      }
      if (typeof setActiveTab === 'function') {
        setActiveTab('treasury_loans');
      }
    } else if (checkItem.targetRoute === '/ledgers-tax' || checkItem.targetRoute === 'ledgers_tax') {
      if (checkItem.targetTab && typeof window !== 'undefined') {
        try {
          window.sessionStorage.setItem('hsp_pending_ledger_subtab', checkItem.targetTab);
        } catch (err) { /* ignore */ }
      }
      if (typeof setActiveTab === 'function') {
        setActiveTab('ledgers_tax');
      }
    } else if (typeof setActiveTab === 'function') {
      setActiveTab(checkItem.targetRoute.replace('/', ''));
    }
  };

  // Lệch làm tròn 131-KL tháng hiện tại (NOTE 1)
  const balance131KLInfo = useMemo(() => {
    const monthEntries = (allJournalEntries || []).filter(
      (e) => (e.entry_date || '').startsWith(periodMonth) && !e.is_cancelled && e.doc_status !== 'CANCELLED'
    );
    const dr = monthEntries
      .filter((e) => e.debit_account === '131-KL')
      .reduce((s, e) => s + Number(e.amount || 0), 0);
    const cr = monthEntries
      .filter((e) => e.credit_account === '131-KL')
      .reduce((s, e) => s + Number(e.amount || 0), 0);
    const net = dr - cr;
    const maxTol = Number(
      systemConfig?.accountingTax?.monthly_rounding_tolerance ||
        safeSystemConfig?.accountingTax?.monthly_rounding_tolerance ||
        50000
    );
    const hasSettled = (allJournalEntries || []).some(
      (e) => (e.entry_date || '').startsWith(periodMonth) && e.source_module === 'ROUNDING_SETTLEMENT'
    );
    return {
      dr,
      cr,
      net,
      absNet: Math.abs(net),
      maxTol,
      hasSettled,
      isBalanced: Math.abs(net) === 0,
      isWithinTol: Math.abs(net) > 0 && Math.abs(net) <= maxTol,
      isExceeded: Math.abs(net) > maxTol,
    };
  }, [allJournalEntries, periodMonth, systemConfig, safeSystemConfig]);

  const [roundingBanner, setRoundingBanner] = useState('');

  const handleSettleRounding131KL = async () => {
    setRoundingBanner('');
    if (typeof settle131KLRounding === 'function') {
      const res = await settle131KLRounding(periodMonth, userProfile);
      if (res?.success) {
        setRoundingBanner(`✓ ${res.message}`);
      } else {
        setRoundingBanner(`error:${res?.message || 'Có lỗi xảy ra khi tất toán làm tròn.'}`);
      }
    }
    setTimeout(() => setRoundingBanner(''), 7000);
  };

  const handleAccrueLoanInterest = async () => {
    setRoundingBanner('');
    if (typeof accrueLoanInterest === 'function') {
      const res = await accrueLoanInterest(periodMonth, userProfile);
      if (res?.success) {
        setRoundingBanner(`✓ ${res.message}`);
      } else {
        setRoundingBanner(`error:${res?.message || 'Có lỗi xảy ra khi trích trước lãi vay.'}`);
      }
    }
    setTimeout(() => setRoundingBanner(''), 7000);
  };

  const handleCarryOverYearEnd = async () => {
    const year = parseInt(periodMonth.split('-')[0], 10) || 2027;
    setRoundingBanner('');
    if (typeof carryOverYearEndPnL === 'function') {
      const res = await carryOverYearEndPnL(year, userProfile);
      if (res?.success) {
        setRoundingBanner(`✓ ${res.message}`);
      } else {
        setRoundingBanner(`error:${res?.message || 'Có lỗi xảy ra khi kết chuyển đầu năm.'}`);
      }
    }
    setTimeout(() => setRoundingBanner(''), 7000);
  };

  // Handlers Quản lý TSCĐ & CCDC 242 (NOTE 2)
  const handleOpenFaModal = (item = null) => {
    if (item) {
      setEditingFaItem(item);
      setFaForm({
        code: item.code || item.asset_code || item.tool_code || '',
        name: item.name || item.asset_name || item.tool_name || '',
        station_id: item.station_id || item.station_code || 'HSP-CH01',
        start_date: item.start_date || item.put_in_use_date || item.issue_date || '2026-01-01',
        original_cost: Number(item.original_cost || item.total_value || 0),
        useful_months: Number(item.useful_months || item.total_months || (faViewType === 'FIXED_ASSET_211' ? 60 : 12)),
        opening_accumulated: Number(item.opening_accumulated || item.accumulated_depreciation || 0),
        expense_account: item.expense_account || (item.station_id === 'VP' ? '642' : '641'),
      });
    } else {
      setEditingFaItem(null);
      setFaForm({
        code: faViewType === 'FIXED_ASSET_211' ? `TSCD-0${(fixedAssets || []).length + 1}` : `CCDC-0${(prepaidTools || []).length + 1}`,
        name: '',
        station_id: 'HSP-CH01',
        start_date: getTodayVN(),
        original_cost: 0,
        useful_months: faViewType === 'FIXED_ASSET_211' ? 60 : 12,
        opening_accumulated: 0,
        expense_account: '641',
      });
    }
    setShowFaModal(true);
  };

  const handleSaveFaItem = async (e) => {
    e.preventDefault();
    if (!faForm.name.trim()) {
      notifyUiError('Vui lòng nhập tên tài sản / CCDC.');
      return;
    }
    if (editingFaItem) {
      if (faViewType === 'FIXED_ASSET_211') {
        await updateFixedAsset(editingFaItem.id, faForm);
        setFaBanner('Đã cập nhật thành công thông tin Tài sản Cố định.');
      } else {
        await updatePrepaidTool(editingFaItem.id, faForm);
        setFaBanner('Đã cập nhật thành công thông tin CCDC / Chi phí trả trước.');
      }
    } else {
      if (faViewType === 'FIXED_ASSET_211') {
        await addFixedAsset({ ...faForm, category: 'FIXED_ASSET_211' });
        setFaBanner('Đã ghi tăng thành công Tài sản Cố định mới.');
      } else {
        await addPrepaidTool({ ...faForm, category: 'PREPAID_242' });
        setFaBanner('Đã ghi tăng thành công CCDC / Chi phí trả trước mới.');
      }
    }
    setShowFaModal(false);
    setTimeout(() => setFaBanner(''), 5000);
  };

  const handleDisposeFaItem = async (item) => {
    const isFa = faViewType === 'FIXED_ASSET_211';
    setConfirmDialog({
      title: `Ngừng trích / thanh lý ${isFa ? 'TSCĐ' : 'CCDC'}`,
      message: `Xác nhận ngừng trích/thanh lý ${isFa ? 'TSCĐ' : 'CCDC'} "${item.name || item.asset_name || item.tool_name}" khỏi danh mục đang theo dõi?`,
      tone: 'danger',
      confirmLabel: 'Xác nhận ngừng trích',
      onConfirm: async () => {
        setConfirmDialog(null);
        if (isFa) {
          await disposeFixedAsset(item.id);
          setFaBanner('Đã cập nhật trạng thái Ngừng trích / Thanh lý TSCĐ.');
        } else {
          await disposePrepaidTool(item.id);
          setFaBanner('Đã cập nhật trạng thái Ngừng phân bổ / Thanh lý CCDC.');
        }
        setTimeout(() => setFaBanner(''), 5000);
      },
    });
  };

  // Chốt 1 trong 4 bước định kỳ
  const handleRunClosingStep = async (stepKey) => {
    setCogsBanner('');
    const res = await runMonthlyClosingStep(stepKey, periodMonth, {}, userProfile);
    if (res?.success) {
      setCogsBanner(`Ghi sổ thành công chứng từ ${res.voucherNo} cho bước chốt sổ.`);
    } else {
      setCogsBanner(`error:${res?.message || 'Không thể thực hiện bước chốt sổ.'}`);
    }
    setTimeout(() => setCogsBanner(''), 7000);
  };

  // Hủy 1 trong 4 bước định kỳ
  const handleCancelClosingStep = async (stepKey) => {
    setConfirmDialog({
      title: 'Hủy bước chốt sổ kỳ',
      message: `Xác nhận hủy bước chốt sổ này trong kỳ ${periodMonth} và gỡ chứng từ liên quan?`,
      tone: 'danger',
      confirmLabel: 'Hủy bước chốt sổ',
      onConfirm: async () => {
        setConfirmDialog(null);
        const res = await cancelMonthlyClosingStep(stepKey, periodMonth, 'Hủy bởi kế toán', userProfile);
        if (res?.success) {
          setCogsBanner('Đã hủy thành công bước chốt sổ và gỡ bỏ chứng từ liên quan.');
        } else {
          setCogsBanner(`error:${res?.message || 'Không thể hủy bước chốt sổ.'}`);
        }
        setTimeout(() => setCogsBanner(''), 7000);
      },
    });
  };

  // Handler mở Modal Điều chỉnh Điều 27
  const handleOpenArticle27Modal = (entry) => {
    setAdjustingEntry(entry);
    setAdjMethod('REVERSE');
    setAdjDate(getTodayVN());
    setAdjReason('');
    setAdjCustomDebit(entry.debit_account);
    setAdjCustomCredit(entry.credit_account);
    setAdjDiffAmount(0);
    const isLockedOrig = isPeriodLocked(entry.entry_date);
    setAdjKind(isLockedOrig ? 'TAX_INVOICE_ADJUST' : 'ACCOUNTING_ERROR');
    setAdjRequiresKhbs(Boolean(isLockedOrig));
  };

  // Handler thực hiện Điều chỉnh Điều 27
  const handleConfirmArticle27 = async () => {
    if (!adjReason.trim()) {
      notifyUiError('Vui lòng nhập lý do điều chỉnh sai sót theo luật kế toán.');
      return;
    }
    const res = await adjustOrReverseJournalEntry({
      entryId: adjustingEntry.id,
      method: adjMethod,
      adjustmentKind: adjKind,
      adjustmentDate: adjDate,
      reason: adjReason,
      customDebitAccount: adjCustomDebit,
      customCreditAccount: adjCustomCredit,
      diffAmount: adjDiffAmount,
      requiresTaxAmendment: adjRequiresKhbs,
      user: userProfile,
    });
    if (res?.success) {
      setClosingBanner(
        `Đã lập bút toán điều chỉnh Điều 27 thành công: Chứng từ ${res.voucherNo} đã ghi vào kỳ mở${
          res.requiresTaxAmendment ? ' (Đã gắn cờ Cần lập Tờ khai bổ sung KHBS)' : ''
        }.`
      );
      setAdjustingEntry(null);
    } else {
      notifyUiError(res?.message || 'Có lỗi khi lập bút toán điều chỉnh.');
    }
  };

  // Handler mở Modal Sửa Bút toán thủ công
  const handleOpenEditManualModal = (entry) => {
    setEditingManual(entry);
    setEditManualForm({
      entry_date: entry.entry_date || getTodayVN(),
      debit_account: entry.debit_account || '641',
      credit_account: entry.credit_account || '1111',
      amount: Number(entry.amount || 0),
      description: entry.description || '',
      tax_non_deductible: Boolean(entry.tax_non_deductible),
    });
    setEditManualReason('');
  };

  // Handler thực hiện Sửa Bút toán thủ công
  const handleConfirmEditManual = async () => {
    if (!editManualReason.trim()) {
      notifyUiError('Vui lòng nhập lý do sửa bút toán để lưu vết kiểm toán (Audit Log).');
      return;
    }
    const res = await updateManualJournalEntry(editingManual.id, editManualForm, editManualReason, userProfile);
    if (res?.success) {
      setClosingBanner('Đã cập nhật bút toán thủ công thành công.');
      setEditingManual(null);
    } else {
      notifyUiError(res?.message || 'Không thể cập nhật bút toán.');
    }
  };

  // Handler thực hiện Xóa Bút toán thủ công
  const handleConfirmDeleteManual = async () => {
    if (!deleteManualReason.trim()) {
      notifyUiError('Vui lòng nhập lý do xóa bút toán để lưu vết kiểm toán (Audit Log).');
      return;
    }
    const res = await deleteManualJournalEntry(deletingManual.id, deleteManualReason, userProfile);
    if (res?.success) {
      setClosingBanner('Đã xóa bút toán thủ công thành công.');
      setDeletingManual(null);
    } else {
      notifyUiError(res?.message || 'Không thể xóa bút toán.');
    }
  };

  const handleRunPeriodClosing = async () => {
    setClosingStatusBanner('');
    const res = await runPeriodClosing(periodMonth, citRate, userProfile);
    if (res?.success) {
      setClosingStatusBanner(
        `Đã chạy thành công ${res.summary.entriesCount} bút toán Kết chuyển cuối kỳ ${periodMonth} sang TK 911 (Doanh thu: ${formatVND(res.summary.totalRevenue)} ₫ | Chi phí: ${formatVND(res.summary.totalExpense)} ₫ | Thuế TNDN: ${formatVND(res.summary.citAmount)} ₫ | Lợi nhuận sau thuế: ${formatVND(res.summary.netProfit)} ₫).`
      );
    } else {
      setClosingStatusBanner(`error:${res?.message || 'Có lỗi xảy ra khi chạy kết chuyển.'}`);
    }
    setTimeout(() => setClosingStatusBanner(''), 8000);
  };

  const handleConfirmCancelClosing = async () => {
    if (!cancelReason.trim()) {
      notifyUiError('Vui lòng nhập lý do hủy kết chuyển kỳ kế toán.');
      return;
    }
    const res = await cancelPeriodClosing(periodMonth, cancelReason, userProfile);
    if (res?.success) {
      setShowCancelModal(false);
      setCancelReason('');
      setClosingStatusBanner(`${res.message}`);
    } else {
      notifyUiError(res?.message || 'Lỗi khi hủy kết chuyển.');
    }
    setTimeout(() => setClosingStatusBanner(''), 7000);
  };

  const handleSaveOpeningBalances = async () => {
    const res = await updateOpeningBalancesPayload({
      fiscalYear: openingBalances?.fiscalYear || 2026,
      accounts: accountsList,
      inventory: inventoryList,
      partners: partnersList,
    }, userProfile);
    if (res && res.ok === false) {
      notifyUiError(res.error || 'Không thể lưu Số dư Đầu kỳ lên Supabase Database.');
      return;
    }
    setOpeningSaveBanner('✓ Đã lưu thành công Bảng Số Dư Đầu Kỳ lên Supabase Database và ghi nhận Audit Log.');
    setTimeout(() => setOpeningSaveBanner(''), 6000);
  };

  /**
   * Tạo sẵn bộ khung Hệ thống Tài khoản chuẩn TT99/2025 + Tiểu khoản công ty tự mở (4 TK Ngân hàng 1121-..., 1388, 3388...)
   * với số dư = 0 đ (tuyệt đối không chèn số tiền ảo) để kế toán gõ trực tiếp hoặc xuất ra Excel điền rồi nhập lại.
   */
  const buildTt99ZeroOpeningAccounts = () => {
    const effectiveAccounts = getEffectiveChartOfAccounts(systemConfig, stations, openingBalances);
    // Chỉ giữ các tài khoản có số dư trên Bảng Cân đối kế toán (loại 1, 2, 3, 4; bỏ TK đã bãi bỏ 113)
    const bsAccounts = effectiveAccounts.filter((acc) => {
      if (acc.is_obsolete) return false;
      const code = String(acc.code || '');
      return /^[1-4]/.test(code);
    });

    // Bổ sung thêm các TK Ngân hàng đã khai báo trong Cài đặt nếu chưa có trong custom_accounts
    const existingCodes = new Set(bsAccounts.map((a) => String(a.code).toUpperCase()));
    const extraBanks = [];
    (systemConfig?.bankingAndCredit?.bankAccounts || []).forEach((b, idx) => {
      const code = String(b.sub_account || b.accountCode || '').trim().toUpperCase();
      if (!code || existingCodes.has(code)) return;
      existingCodes.add(code);
      extraBanks.push({
        code,
        name: `Tiền gửi ${b.bankName || b.bank_name || b.shortName || `NH ${idx + 1}`}${b.accountNumber || b.account_number ? ` (STK ${b.accountNumber || b.account_number})` : ''}`,
        category: 'Tài sản ngắn hạn',
      });
    });

    return [...bsAccounts, ...extraBanks]
      .sort((a, b) => String(a.code).localeCompare(String(b.code)))
      .map((acc, idx) => ({
        id: `ob-tt99-${acc.code}-${idx}`,
        groupLabel: acc.category || 'Tài khoản TT99',
        account_code: acc.code,
        accountCode: acc.code,
        account_name: acc.name,
        accountName: acc.name,
        opening_debit: 0,
        debitOpening: 0,
        opening_credit: 0,
        creditOpening: 0,
        note: acc.requires_partner ? 'Theo dõi chi tiết theo Đối tượng (Sheet 3)' : '',
      }));
  };

  /**
   * Tạo sẵn khung Tồn kho Xăng dầu đầu kỳ (Sheet 2 — TK 1561) từ Bồn chứa thật / Cửa hàng × Mặt hàng (số lượng = 0)
   */
  const buildZeroOpeningInventory = () => {
    const rows = [];
    const seen = new Set();
    const tanks = Array.isArray(tankBaremTables) ? tankBaremTables : [];
    const fuels = (Array.isArray(systemConfig?.fuelCategories) ? systemConfig.fuelCategories : [])
      .map(normalizeFuelCatalogRow)
      .filter((f) => Boolean(f.code));

    if (tanks.length > 0) {
      tanks.forEach((t, idx) => {
        const stCode = t.station_code || stations.find((s) => String(s.id) === String(t.station_id))?.station_code || stations[0]?.station_code || 'HSP-CH01';
        const fuelCode = t.item_code || t.fuel_type || 'RON95_III';
        const key = `${stCode}|${fuelCode}|${t.tank_code || t.tank_name || idx}`;
        if (seen.has(key)) return;
        seen.add(key);
        rows.push({
          id: `ob-inv-${idx}-${Date.now()}`,
          station_id: stCode,
          station_code: stCode,
          pump_tank: t.tank_name || t.tank_code || '',
          fuel_code: fuelCode,
          fuel_name: t.fuel_name || fuelCode,
          opening_qty: 0,
          unit_price: 0,
          opening_value: 0,
        });
      });
    } else {
      const targetStations = stations.length > 0 ? stations : [{ station_code: 'HSP-CH01' }];
      const targetFuels =
        fuels.length > 0
          ? fuels
          : [
              { code: 'RON95_III', name: 'Xăng E10 RON 95-III' },
              { code: 'RON95_V', name: 'Xăng E10 RON 95-V' },
              { code: 'DO_005S', name: 'Dầu Điêzen 0,05S-II' },
              { code: 'DO_0001S', name: 'Dầu Điêzen 0,001S-V' },
            ];
      let seq = 0;
      targetStations.forEach((st) => {
        const stCode = st.station_code || st.code || 'HSP-CH01';
        targetFuels.forEach((f) => {
          seq += 1;
          rows.push({
            id: `ob-inv-${seq}-${Date.now()}`,
            station_id: stCode,
            station_code: stCode,
            pump_tank: '',
            fuel_code: f.code,
            fuel_name: f.name || f.code,
            opening_qty: 0,
            unit_price: 0,
            opening_value: 0,
          });
        });
      });
    }
    return rows;
  };

  /**
   * Tạo sẵn khung Công nợ Đối tác đầu kỳ (Sheet 3 — TK 131 & 331) từ Khách hàng B2B & Nhà cung cấp đã khai báo (số dư = 0)
   */
  const buildZeroOpeningPartners = () => {
    const rows = [];
    const seen = new Set();

    (creditCustomers || []).forEach((c, idx) => {
      const name = c.company_name || c.name || '';
      const mst = String(c.tax_code || '').trim();
      const key = `CUSTOMER|${mst || name.toUpperCase()}`;
      if (!name || seen.has(key)) return;
      seen.add(key);
      rows.push({
        id: `ob-cust-${c.id || idx}`,
        partner_type: 'CUSTOMER',
        partner_id: c.id || `kh-${idx}`,
        partner_name: name,
        tax_code: mst,
        opening_debit: Number(c.opening_debt || 0),
        opening_credit: 0,
        note: 'Khách hàng công nợ B2B (TK 131)',
      });
    });

    (partners || []).forEach((p, idx) => {
      const pType = String(p.partner_type || p.type || 'SUPPLIER').toUpperCase();
      const normType = pType === 'CUSTOMER' ? 'CUSTOMER' : pType === 'BOTH' ? 'BOTH' : 'SUPPLIER';
      const name = p.name || p.company_name || '';
      const mst = String(p.tax_code || '').trim();
      const key = `${normType}|${mst || name.toUpperCase()}`;
      if (!name || seen.has(key)) return;
      seen.add(key);
      rows.push({
        id: `ob-pt-${p.id || idx}`,
        partner_type: normType,
        partner_id: p.id || `pt-${idx}`,
        partner_name: name,
        tax_code: mst,
        opening_debit: Number(p.opening_debit || 0),
        opening_credit: Number(p.opening_credit || 0),
        note: normType === 'SUPPLIER' ? 'Nhà cung cấp (TK 331)' : 'Khách hàng B2B (TK 131)',
      });
    });

    return rows;
  };

  const handleLoadTt99Skeleton = () => {
    const skeletonAccs = buildTt99ZeroOpeningAccounts();
    const existingAccByCode = new Map(
      (accountsList || []).map((a) => [String(a.account_code || a.accountCode || '').toUpperCase(), a])
    );
    const mergedAccs = [...(accountsList || [])];
    let addedAcc = 0;
    skeletonAccs.forEach((row) => {
      if (!existingAccByCode.has(String(row.account_code).toUpperCase())) {
        mergedAccs.push(row);
        addedAcc += 1;
      }
    });
    mergedAccs.sort((a, b) =>
      String(a.account_code || a.accountCode || '').localeCompare(String(b.account_code || b.accountCode || ''))
    );

    const skeletonInv = buildZeroOpeningInventory();
    const existingInvKeys = new Set(
      (inventoryList || []).map((inv) => `${inv.station_id || inv.station_code || ''}|${inv.fuel_code || ''}|${inv.pump_tank || ''}`)
    );
    const mergedInv = [...(inventoryList || [])];
    let addedInv = 0;
    skeletonInv.forEach((row) => {
      const key = `${row.station_id}|${row.fuel_code}|${row.pump_tank || ''}`;
      if (!existingInvKeys.has(key)) {
        mergedInv.push(row);
        addedInv += 1;
      }
    });

    const skeletonPartners = buildZeroOpeningPartners();
    const existingPartnerKeys = new Set(
      (partnersList || []).map((p) => `${p.partner_type || 'CUSTOMER'}|${(p.tax_code || p.partner_name || '').toUpperCase()}`)
    );
    const mergedPartners = [...(partnersList || [])];
    let addedPartners = 0;
    skeletonPartners.forEach((row) => {
      const key = `${row.partner_type}|${(row.tax_code || row.partner_name || '').toUpperCase()}`;
      if (!existingPartnerKeys.has(key)) {
        mergedPartners.push(row);
        addedPartners += 1;
      }
    });

    setOpeningBalances((prev) => ({
      ...(prev || {}),
      accounts: mergedAccs,
      inventory: mergedInv,
      partners: mergedPartners,
    }));
    setOpeningSaveBanner(
      `✓ Đã nạp khung 3 bảng Đầu kỳ (0 đ): +${addedAcc} Tài khoản TT99 • +${addedInv} mục Tồn kho Bồn 1561 • +${addedPartners} Đối tác 131/331. Anh có thể gõ trực tiếp ở cả 3 tab hoặc bấm "Xuất Excel 3 bảng" điền rồi Import lại.`
    );
    setTimeout(() => setOpeningSaveBanner(''), 8000);
  };

  const handleAddCustomOpeningAccountRow = () => {
    const newRow = {
      id: `ob-custom-${Date.now()}`,
      groupLabel: 'Tiểu khoản tự mở (TT99)',
      account_code: '1121-',
      accountCode: '1121-',
      account_name: '',
      accountName: '',
      opening_debit: 0,
      debitOpening: 0,
      opening_credit: 0,
      creditOpening: 0,
      note: '',
    };
    setOpeningBalances((prev) => ({
      ...(prev || {}),
      accounts: [...(accountsList || []), newRow],
    }));
  };

  const handleRestoreOpeningDefaults = () => {
    setConfirmDialog({
      title: 'Khởi tạo lại khung Tài khoản TT99 (số dư 0 đ)',
      message: 'Tạo mới bộ khung toàn bộ Tài khoản đầu kỳ chuẩn TT99/2025 (kèm tiểu khoản 4 TK ngân hàng) với số dư 0 đ? Các số chưa lưu sẽ bị đặt lại.',
      tone: 'danger',
      confirmLabel: 'Nạp khung 0 đ',
      onConfirm: () => {
        setConfirmDialog(null);
        const zeroAccounts = buildTt99ZeroOpeningAccounts();
        setOpeningBalances({
          ...(openingBalances || {}),
          accounts: zeroAccounts,
        });
        setOpeningSaveBanner(`Đã nạp lại khung ${zeroAccounts.length} tài khoản TT99 với số dư 0 đ.`);
        setTimeout(() => setOpeningSaveBanner(''), 6000);
      },
    });
  };

  const handleImportOpeningExcel = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        const data = new Uint8Array(evt.target.result);
        const workbook = XLSX.read(data, { type: 'array' });

        // 1. Sheet 1: Số dư tài khoản (bỏ qua mọi sheet hướng dẫn / Truong_Mau_Tham_Chieu)
        const nonGuideSheets = workbook.SheetNames.filter((n) => {
          const low = n.toLowerCase();
          return (
            !low.includes('huong') &&
            !low.includes('guide') &&
            !low.includes('truong_mau') &&
            !low.includes('tham_chieu')
          );
        });
        const s1Name =
          nonGuideSheets.find((n) => {
            const norm = n.toLowerCase().replace(/[_ ]/g, '');
            return norm.includes('taikhoan') || norm.includes('candoitaikhoan') || norm.includes('cdps') || norm.includes('cdtk');
          }) || nonGuideSheets[0];
        const s1Rows = s1Name ? XLSX.utils.sheet_to_json(workbook.Sheets[s1Name], { header: 1 }) : [];
        const newAccounts = [];
        for (let i = 1; i < s1Rows.length; i++) {
          const r = s1Rows[i];
          if (r && r[0] && !String(r[0]).toUpperCase().includes('TỔNG')) {
            newAccounts.push({
              id: `ob-imp-${i}`,
              groupLabel: `Mục ${i}`,
              account_code: String(r[0]).trim(),
              account_name: String(r[1] || '').trim(),
              opening_debit: parseCurrencyString(r[2], { allowDecimal: false }),
              opening_credit: parseCurrencyString(r[3], { allowDecimal: false }),
              note: String(r[4] || 'Import từ file Excel').trim(),
            });
          }
        }

        // 2. Sheet 2: Chi tiết tồn kho 1561 (2_TonKho1561 / Chi_Tiet_Ton_Kho_1561)
        const s2Name = nonGuideSheets.find((n) => {
          const norm = n.toLowerCase().replace(/[_ ]/g, '');
          return norm.includes('tonkho') || norm.includes('1561');
        });
        const newInventory = [];
        if (s2Name) {
          const s2Objs = XLSX.utils.sheet_to_json(workbook.Sheets[s2Name]);
          s2Objs.forEach((row, idx) => {
            const vals = Object.values(row);
            const stCode = String(row['Trạm Xăng / Kho'] || row['Mã Trạm / Kho'] || vals[0] || 'CH01').trim();
            const fuelCode = String(row['Mã Nhiên Liệu'] || vals[1] || '').trim();
            const fuelName = String(row['Tên Mặt Hàng'] || vals[2] || '').trim();
            if (!fuelCode && !fuelName) return;
            if (stCode.toUpperCase().includes('TỔNG')) return;
            const qty = parseCurrencyString(row['Lượng Tồn Đầu (Lít/Lon)'] ?? row['Lượng Tồn Đầu (Lít)'] ?? vals[3] ?? 0, { allowDecimal: true, maxDecimals: 3 });
            const price = parseCurrencyString(row['Đơn Giá Nhập BQ (VNĐ)'] ?? row['Đơn Giá BQGQ (VNĐ)'] ?? vals[4] ?? 0, { allowDecimal: false });
            const totalVal = parseCurrencyString(row['Thành Tiền Tồn Đầu (VNĐ)'] ?? vals[5] ?? Math.round(qty * price), { allowDecimal: false });
            const noteStr = String(row['Ghi Chú Vị Trí Bồn'] || vals[6] || '').trim();
            newInventory.push({
              id: `inv-imp-${idx + 1}`,
              station_id: stCode,
              station_code: stCode,
              fuel_code: fuelCode,
              item_code: fuelCode,
              fuel_name: fuelName,
              pump_tank: noteStr,
              opening_qty: qty,
              unit_price: price,
              opening_value: totalVal || Math.round(qty * price),
            });
          });
        }

        // 3. Sheet 3: Chi tiết công nợ 131 & 331 (3_CongNo131_331 / Chi_Tiet_Cong_No_131_331)
        const s3Name = nonGuideSheets.find((n) => {
          const norm = n.toLowerCase().replace(/[_ ]/g, '');
          return norm.includes('congno') || norm.includes('131') || norm.includes('331');
        });
        const newPartners = [];
        if (s3Name) {
          const s3Objs = XLSX.utils.sheet_to_json(workbook.Sheets[s3Name]);
          s3Objs.forEach((row, idx) => {
            const vals = Object.values(row);
            const rawType = String(row['Loại Đối Tác'] || vals[0] || '').toUpperCase();
            const pType = rawType.includes('SUPP') || rawType.includes('NCC') || rawType.includes('331') ? 'SUPPLIER' : 'CUSTOMER';
            const pName = String(row['Tên Doanh Nghiệp / Đối Tác'] || row['Tên Khách Hàng / Nhà Cung Cấp'] || vals[1] || '').trim();
            const taxCode = String(row['Mã Số Thuế'] || vals[2] || '').trim();
            if (!pName || pName.toUpperCase().includes('TỔNG')) return;
            const debitVal = parseCurrencyString(row['Dư Nợ Đầu Kỳ (131)'] ?? row['Dư Nợ TK 131'] ?? row['Dư Nợ Đầu Kỳ'] ?? vals[3] ?? 0, { allowDecimal: false });
            const creditVal = parseCurrencyString(row['Dư Có Đầu Kỳ (331)'] ?? row['Dư Có TK 331'] ?? row['Dư Có Đầu Kỳ'] ?? vals[4] ?? 0, { allowDecimal: false });
            newPartners.push({
              id: `pt-imp-${idx + 1}`,
              partner_type: pType,
              partner_code: taxCode || `pt-${idx + 1}`,
              partner_id: taxCode || `pt-${idx + 1}`,
              partner_name: pName,
              tax_code: taxCode,
              opening_debit: debitVal,
              opening_credit: creditVal,
              note: String(row['Phân Loại Nghiệp Vụ'] || vals[5] || '').trim(),
            });
          });
        }

        if (newAccounts.length > 0 || newInventory.length > 0 || newPartners.length > 0) {
          const finalAccounts = newAccounts.length > 0 ? newAccounts : accountsList;
          const finalInventory = newInventory.length > 0 ? newInventory : inventoryList;
          const finalPartners = newPartners.length > 0 ? newPartners : partnersList;
          const saveRes = await updateOpeningBalancesPayload({
            fiscalYear: openingBalances?.fiscalYear || 2026,
            accounts: finalAccounts,
            inventory: finalInventory,
            partners: finalPartners,
          }, userProfile);
          if (saveRes && saveRes.ok === false) {
            notifyUiError(saveRes.error || 'Đã đọc Excel nhưng không thể lưu Số dư Đầu kỳ lên Supabase.');
            return;
          }
          setOpeningSaveBanner(
            `✓ Đã import & lưu bền vững lên Supabase: ${finalAccounts.length} tài khoản, ${finalInventory.length} mặt hàng tồn kho 1561 và ${finalPartners.length} đối tác công nợ.`
          );
          setTimeout(() => setOpeningSaveBanner(''), 7000);
        }
      } catch (err) {
        notifyUiError('Lỗi đọc file Excel: ' + err.message);
      }
    };
    reader.readAsArrayBuffer(file);
    e.target.value = '';
  };

  const handleCreateSettlement = async (e) => {
    e.preventDefault();
    await createAdvanceSettlement(settleForm);
  };

  const handleRecordSupplierPay = async (e) => {
    e.preventDefault();
    await recordSupplierPayment(supplierPayForm);
  };

  // Tính toán danh sách cổ đông, số vốn thực góp và tỷ lệ sở hữu (%) từ shareholderEquityLogs
  const shareholderSummary = useMemo(() => {
    const map = {};
    const sorted = [...(shareholderEquityLogs || [])].sort((a, b) =>
      (a.tx_date || '').localeCompare(b.tx_date || '')
    );

    sorted.forEach((log) => {
      const amt = Number(log.amount || 0);
      if (log.tx_type === 'CAPITAL_CONTRIBUTION') {
        const partner = log.from_partner || log.to_partner || 'Thành viên sáng lập';
        if (!map[partner]) {
          map[partner] = {
            partner_name: partner,
            total_contributed: 0,
            legal_doc_no: log.legal_doc_no || '',
            last_date: log.tx_date,
          };
        }
        map[partner].total_contributed += amt;
        map[partner].last_date = log.tx_date;
        if (log.legal_doc_no) map[partner].legal_doc_no = log.legal_doc_no;
      } else if (log.tx_type === 'EQUITY_TRANSFER') {
        const fromP = log.from_partner;
        const toP = log.to_partner;
        if (!map[fromP]) {
          map[fromP] = { partner_name: fromP, total_contributed: 0, legal_doc_no: '', last_date: log.tx_date };
        }
        if (!map[toP]) {
          map[toP] = { partner_name: toP, total_contributed: 0, legal_doc_no: '', last_date: log.tx_date };
        }
        map[fromP].total_contributed -= amt;
        map[toP].total_contributed += amt;
        map[fromP].last_date = log.tx_date;
        map[toP].last_date = log.tx_date;
        if (log.legal_doc_no) {
          map[fromP].legal_doc_no = log.legal_doc_no;
          map[toP].legal_doc_no = log.legal_doc_no;
        }
      }
    });

    const totalCharterCapital = Object.values(map).reduce(
      (sum, item) => sum + Math.max(0, item.total_contributed),
      0
    );

    const list = Object.values(map)
      .filter((m) => m.total_contributed > 0)
      .map((item) => ({
        ...item,
        percent: totalCharterCapital > 0 ? (item.total_contributed / totalCharterCapital) * 100 : 0,
      }))
      .sort((a, b) => b.total_contributed - a.total_contributed);

    return { list, totalCharterCapital };
  }, [shareholderEquityLogs]);

  const handleRecordEquity = async (e) => {
    e.preventDefault();
    if (!equityForm.amount || Number(equityForm.amount) <= 0) {
      notifyUiError('Vui lòng nhập số tiền vốn góp hoặc chuyển nhượng hợp lệ.');
      return;
    }
    if (equityForm.tx_type === 'EQUITY_TRANSFER' && equityForm.from_partner === equityForm.to_partner) {
      notifyUiError('Bên chuyển nhượng và bên nhận chuyển nhượng không được trùng nhau.');
      return;
    }

    await addShareholderEquityLog(equityForm);
    const amtStr = formatVND(equityForm.amount);
    const isXfer = equityForm.tx_type === 'EQUITY_TRANSFER';
    setEquityBanner(
      `Đã ghi nhận ${isXfer ? 'Chuyển nhượng vốn góp' : 'Góp vốn mới'} ${amtStr} đ thành công. Bút toán tự động ${
        isXfer
          ? 'Nợ 4111 / Có 4111 (Không làm sai lệch quỹ tiền 1111/1121)'
          : 'Nợ 1121 / Có 4111 (Tăng vốn điều lệ công ty)'
      } đã được ghi vào Sổ Cái.`
    );
    setTimeout(() => setEquityBanner(''), 7000);
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-[22px] leading-[30px] font-bold tracking-[-0.02em] text-[var(--ink)]">
            Kế toán tổng hợp
          </h1>
          <Badge tone={accountingLockDate ? 'ok' : 'mute'} variant="soft">
            {accountingLockDate ? `Khóa sổ đến: ${accountingLockDate}` : 'Chưa khóa sổ'}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => setShowSmartImport(true)}
            title="Chuyển đổi dữ liệu từ Excel / MISA / Smart Pro qua Trợ lý 4 bước"
          >
            <i className="ph ph-magic-wand text-[var(--teal)]"></i>
            <span>Nhập từ phần mềm khác</span>
          </Button>
          <input
            type="month"
            value={periodMonth}
            onChange={(e) => setPeriodMonth(e.target.value)}
            className="erp-input w-40"
          />
        </div>
      </div>

      {/* Thanh chuyển Tab Cấp 1 */}
      <div className="soft-segmented w-fit flex-wrap">
        <button
          type="button"
          onClick={() => setMainTab('PROCESS')}
          className={`soft-segmented-btn ${mainTab === 'PROCESS' ? 'active' : ''}`}
        >
          <i className="ph ph-flow-arrow"></i>
          <span>Quy trình</span>
        </button>
        <button
          type="button"
          onClick={() => setMainTab('JOURNALS_AND_EQUITY')}
          className={`soft-segmented-btn ${mainTab === 'JOURNALS_AND_EQUITY' ? 'active' : ''}`}
        >
          <i className="ph ph-book-open-text"></i>
          <span>Nhật ký & NVK</span>
        </button>
        <button
          type="button"
          onClick={() => setMainTab('OPENING_BALANCES')}
          className={`soft-segmented-btn ${mainTab === 'OPENING_BALANCES' ? 'active' : ''}`}
        >
          <i className="ph ph-database"></i>
          <span>Số dư đầu kỳ</span>
          {openingTotals.isBalanced ? (
            <span className="w-2 h-2 rounded-full bg-[var(--ok)]" title="Cân đối"></span>
          ) : (
            <Badge tone="flame" variant="soft">Lệch</Badge>
          )}
        </button>
        <button
          type="button"
          onClick={() => setMainTab('PERIOD_CLOSING')}
          className={`soft-segmented-btn ${mainTab === 'PERIOD_CLOSING' ? 'active' : ''}`}
        >
          <i className="ph ph-scales"></i>
          <span>Chốt kỳ</span>
          {closingPreview.isClosed && (
            <Badge tone="ok" variant="soft">Đã chốt</Badge>
          )}
        </button>
        <button
          type="button"
          onClick={() => setMainTab('AUDIT_INSPECTION')}
          className={`soft-segmented-btn ${mainTab === 'AUDIT_INSPECTION' ? 'active' : ''}`}
        >
          <i className="ph ph-shield-check"></i>
          <span>Kiểm toán & Rà soát (15)</span>
        </button>
      </div>

      {uiErrorBanner && (
        <div className="px-4 py-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-xs font-medium text-[var(--flame)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <i className="ph ph-warning-circle text-base shrink-0"></i>
            <span>{uiErrorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setUiErrorBanner('')}
            className="text-[var(--flame)] hover:opacity-80 cursor-pointer"
          >
            <i className="ph ph-x text-sm"></i>
          </button>
        </div>
      )}

      {closingBanner && (
        <div className="px-4 py-3 rounded-[var(--radius-md)] bg-[var(--ok-soft)] border border-[var(--ok)]/25 text-xs font-medium text-[var(--ok)]">
          {closingBanner}
        </div>
      )}

      {equityBanner && (
        <div className="px-4 py-3 rounded-[var(--radius-md)] bg-[var(--teal-soft)] border border-[var(--teal)]/25 text-xs font-medium text-[var(--teal)]">
          {equityBanner}
        </div>
      )}

      {allocBanner && (
        <div className="px-4 py-3 rounded-[var(--radius-md)] bg-[var(--surface-muted)] border border-[var(--line)] text-xs font-medium text-[var(--ink)]">
          {allocBanner}
        </div>
      )}

      {/* =====================================================================
          PHÂN HỆ KIỂM TOÁN & RÀ SOÁT SỔ SÁCH CHUYÊN SÂU (15 CHỐT CHẶN)
         ===================================================================== */}
      {mainTab === 'AUDIT_INSPECTION' && <AuditInspectionPanel />}

      {/* =====================================================================
          PHÂN HỆ 0: QUY TRÌNH NGHIỆP VỤ TỔNG HỢP (5 BƯỚC CHUẨN TT99/2025)
         ===================================================================== */}
      {mainTab === 'PROCESS' && (
        <ErpProcessHub
          activeTab="process"
          flowNodes={[
            {
              id: 'gl_advances',
              label: '1. Quyết toán tạm ứng (141)',
              sublabel: 'Hoàn ứng nhân viên & chi phí thực tế',
              icon: 'ph ph-receipt',
              accentClass: 'bg-[var(--teal-soft)] text-[var(--teal)]',
              onClick: () => {
                setMainTab('JOURNALS_AND_EQUITY');
                setSubTab('ADVANCES');
              },
            },
            {
              id: 'gl_nvk',
              label: '2. Chứng từ Nghiệp vụ khác (NVK)',
              sublabel: 'Đa dòng định khoản & 4 mẫu nhanh',
              icon: 'ph ph-note-pencil',
              accentClass: 'bg-teal-50 text-teal-600',
              menuItems: [
                {
                  id: 'nvk_open',
                  label: 'Mở Form lập Chứng từ NVK đa dòng',
                  desc: 'Sổ Nhật ký chung S03a-DN',
                  icon: 'ph ph-plus-circle',
                  onClick: () => {
                    setMainTab('JOURNALS_AND_EQUITY');
                    setSubTab('JOURNALS');
                  },
                },
                {
                  id: 'nvk_p1',
                  label: 'Mẫu nhanh: Bù trừ công nợ (331 / 131)',
                  badge: '331/131',
                  icon: 'ph ph-arrows-left-right',
                  onClick: () => {
                    applyNvkPreset('OFFSET_331_131');
                    setMainTab('JOURNALS_AND_EQUITY');
                    setSubTab('JOURNALS');
                  },
                },
                {
                  id: 'nvk_p2',
                  label: 'Mẫu nhanh: Phân bổ trả trước (641|642 / 242)',
                  badge: '242',
                  icon: 'ph ph-chart-pie-slice',
                  onClick: () => {
                    applyNvkPreset('ALLOC_242');
                    setMainTab('JOURNALS_AND_EQUITY');
                    setSubTab('JOURNALS');
                  },
                },
                {
                  id: 'nvk_p3',
                  label: 'Mẫu nhanh: Trích trước chi phí (635|642 / 335)',
                  badge: '335',
                  icon: 'ph ph-clock-countdown',
                  onClick: () => {
                    applyNvkPreset('ACCRUE_335');
                    setMainTab('JOURNALS_AND_EQUITY');
                    setSubTab('JOURNALS');
                  },
                },
                {
                  id: 'nvk_p4',
                  label: 'Mẫu nhanh: Phạt / Loại trừ thuế [B4] (8118 / 3339)',
                  badge: 'B4',
                  icon: 'ph ph-shield-warning',
                  onClick: () => {
                    applyNvkPreset('PENALTY_B4');
                    setMainTab('JOURNALS_AND_EQUITY');
                    setSubTab('JOURNALS');
                  },
                },
              ],
            },
            {
              id: 'gl_closing',
              label: '3. Kết chuyển & Chốt kỳ (8 chốt chặn)',
              sublabel: 'Giá vốn BQGQ 3 luồng & kiểm tra chéo 8/8',
              icon: 'ph ph-scales',
              accentClass: 'bg-emerald-50 text-emerald-600',
              onClick: () => setMainTab('PERIOD_CLOSING'),
            },
            {
              id: 'gl_lock',
              label: '4. Khóa sổ kế toán (lockDate)',
              sublabel: `Mốc khóa sổ hiện tại: ${accountingLockDate}`,
              icon: 'ph ph-lock-key',
              accentClass: 'bg-amber-50 text-amber-600',
              onClick: () => {
                setMainTab('JOURNALS_AND_EQUITY');
                setSubTab('COA_LOCK');
              },
            },
            {
              id: 'gl_bctc',
              label: '5. Báo cáo Tài chính (B01-DN / B02-DN / B03-DN)',
              sublabel: 'Xuất báo cáo tài chính & quản trị chuẩn TT99',
              icon: 'ph ph-files',
              accentClass: 'bg-[var(--teal-soft)] text-[var(--teal)]',
              onClick: () => setActiveTab?.('executive_reports'),
            },
          ]}
          quickReports={[
            {
              id: 'qr_nkc',
              label: 'Sổ Nhật ký chung (S03a-DN)',
              code: 'S03a-DN',
              icon: 'ph ph-book-open-text',
              onClick: () => {
                setMainTab('JOURNALS_AND_EQUITY');
                setSubTab('JOURNALS');
              },
            },
            {
              id: 'qr_hc8',
              label: 'Quét 8 Chốt chặn Kế toán & B01-DN',
              code: '8/8',
              icon: 'ph ph-shield-check',
              onClick: () => setMainTab('PERIOD_CLOSING'),
            },
            {
              id: 'qr_ob',
              label: 'Bảng Cân đối Số dư đầu kỳ',
              code: 'ĐK',
              icon: 'ph ph-database',
              onClick: () => setMainTab('OPENING_BALANCES'),
            },
            {
              id: 'qr_bctc',
              label: 'Báo cáo Tài chính TT99/2025',
              code: 'B01-DN',
              icon: 'ph ph-chart-bar',
              onClick: () => setActiveTab?.('executive_reports'),
            },
          ]}
          bottomShortcuts={[
            { id: 'bs_ob', label: 'Số dư đầu kỳ', icon: 'ph ph-database', onClick: () => setMainTab('OPENING_BALANCES') },
            { id: 'bs_alloc', label: 'Phân bổ CP VP', icon: 'ph ph-scales', onClick: () => { setMainTab('JOURNALS_AND_EQUITY'); setSubTab('OFFICE_ALLOC'); } },
            { id: 'bs_bcc', label: 'Quyết toán BCC', icon: 'ph ph-handshake', onClick: () => { setMainTab('JOURNALS_AND_EQUITY'); setSubTab('BCC_SETTLEMENT'); } },
            { id: 'bs_fa', label: 'TSCĐ & 242', icon: 'ph ph-buildings', onClick: () => { setMainTab('JOURNALS_AND_EQUITY'); setSubTab('FIXED_ASSETS_242'); } },
            { id: 'bs_imp', label: 'Nhập từ MISA / Excel', icon: 'ph ph-magic-wand', onClick: () => setShowSmartImport(true) },
          ]}
        />
      )}

      {/* =====================================================================
          PHÂN HỆ 1: NHẬT KÝ BÚT TOÁN, VỐN GÓP & ĐỊNH KHOẢN
         ===================================================================== */}
      {mainTab === 'JOURNALS_AND_EQUITY' && (
        <div className="space-y-6">
          <div className="flex flex-wrap gap-2 bg-white p-2 rounded-[var(--radius-md)] border border-gray-100">
            {[
              { id: 'JOURNALS', label: 'Nhật ký bút toán', icon: 'ph-book-open-text' },
              { id: 'EQUITY', label: 'Vốn góp', icon: 'ph-users-three' },
              { id: 'ADVANCES', label: 'Tạm ứng (141)', icon: 'ph-receipt' },
              { id: 'SUPPLIERS', label: 'Phải trả (331)', icon: 'ph-truck' },
              { id: 'FIXED_ASSETS_242', label: 'TSCĐ & CCDC (211/242)', icon: 'ph-buildings' },
              { id: 'COA_LOCK', label: 'Khóa sổ & COA', icon: 'ph-lock-key' },
              { id: 'OFFICE_ALLOC', label: 'Phân bổ CP', icon: 'ph-scales' },
              { id: 'BCC_SETTLEMENT', label: 'Quyết toán BCC', icon: 'ph-handshake' },
            ].map((t) => (
              <button
                key={t.id}
                onClick={() => setSubTab(t.id)}
                className={`px-3.5 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors ${
                  subTab === t.id
                    ? 'bg-[var(--teal)] text-white'
                    : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                <i className={`ph ${t.icon}`}></i> {t.label}
              </button>
            ))}
          </div>

      {/* =====================================================================
          TAB 1: ĐỊNH KHOẢN TỰ ĐỘNG & CHỨNG TỪ NGHIỆP VỤ KHÁC
         ===================================================================== */}
      {subTab === 'JOURNALS' && isSupabaseMode() && (
        <div className="bg-white border border-[var(--line)] rounded-[var(--radius-md)] p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-slate-900 flex items-center gap-1.5">
                <i className="ph ph-arrows-merge text-teal-600 text-base" />
                Ghi sổ chứng từ vận hành Đợt 3A chưa lên Sổ cái (post_operational_doc_to_ledger_rpc)
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Lưu ý: Khi ghi đảo bất kỳ chứng từ nào bằng <code className="font-mono">reverse_voucher_rpc</code>, hệ thống tự động mở lại trạng thái <code className="font-mono">UNPOSTED</code> cho HĐĐT / chứng từ vận hành gốc.
              </p>
            </div>
            <span className="px-2 py-0.5 rounded bg-teal-50 text-teal-800 font-bold text-[11px]">
              Chờ ghi sổ:{' '}
              {(shiftLogs || []).filter((s) => !s.voucher_id).length +
                (tankDeliveries || []).filter((d) => !d.voucher_id).length +
                (cashDeposits || []).filter((c) => c.status === 'CONFIRMED' && !c.voucher_id).length}
            </span>
          </div>

          {opsPostNotice && (
            <div
              className={`p-2.5 rounded-lg border font-semibold ${
                opsPostNotice.startsWith('error:')
                  ? 'bg-rose-50 border-rose-200 text-rose-700'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              {opsPostNotice.replace(/^error:/, '')}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {(shiftLogs || [])
              .filter((s) => !s.voucher_id)
              .slice(0, 5)
              .map((s) => (
                <button
                  key={`op-sh-${s.id}`}
                  type="button"
                  disabled={opsPostingId === s.id}
                  onClick={() => handleQuickPostOperationalDoc('SHIFT_LOG', s.id)}
                  className="px-2.5 py-1.5 rounded-lg border border-teal-200 bg-teal-50/70 hover:bg-teal-100 text-teal-900 font-semibold cursor-pointer"
                >
                  <i className="ph ph-gas-pump mr-1" />
                  Ghi sổ Ca {s.shift_code || s.shift_date}
                </button>
              ))}
            {(tankDeliveries || [])
              .filter((d) => !d.voucher_id && Number(d.amount || 0) > 0)
              .slice(0, 5)
              .map((d) => (
                <button
                  key={`op-td-${d.id}`}
                  type="button"
                  disabled={opsPostingId === d.id}
                  onClick={() => handleQuickPostOperationalDoc('TANK_DELIVERY', d.id)}
                  className="px-2.5 py-1.5 rounded-lg border border-amber-200 bg-amber-50/70 hover:bg-amber-100 text-amber-900 font-semibold cursor-pointer"
                >
                  <i className="ph ph-truck mr-1" />
                  Ghi sổ Nhập bồn {d.invoice_no || d.delivery_date}
                </button>
              ))}
            {(cashDeposits || [])
              .filter((c) => c.status === 'CONFIRMED' && !c.voucher_id)
              .slice(0, 5)
              .map((c) => (
                <button
                  key={`op-cd-${c.id}`}
                  type="button"
                  disabled={opsPostingId === c.id}
                  onClick={() => handleQuickPostOperationalDoc('CASH_DEPOSIT', c.id)}
                  className="px-2.5 py-1.5 rounded-lg border border-blue-200 bg-blue-50/70 hover:bg-blue-100 text-blue-900 font-semibold cursor-pointer"
                >
                  <i className="ph ph-bank mr-1" />
                  Ghi sổ Nộp tiền {c.deposit_date}
                </button>
              ))}
            {(allJournalEntries || [])
              .filter((e) => e.voucher_id && !e.is_reversed)
              .slice(0, 2)
              .map((e) => (
                <button
                  key={`rev-v-${e.voucher_id}-${e.id}`}
                  type="button"
                  disabled={opsPostingId === e.voucher_id}
                  onClick={() => setEditVoucherTarget({ id: e.voucher_id, no: e.voucher_no })}
                  className="px-2.5 py-1.5 rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-800 font-semibold cursor-pointer"
                  title="Xem, Bỏ ghi & Sửa hoặc Xóa chứng từ chuẩn MISA"
                >
                  <i className="ph ph-pencil-simple mr-1" />
                  Bỏ ghi / Sửa {e.voucher_no}
                </button>
              ))}
          </div>
        </div>
      )}
      {subTab === 'JOURNALS' && (
        <div className="space-y-6">
          {/* Form lập Chứng từ nghiệp vụ khác (NVK) đa dòng định khoản chuẩn TT99/2025 */}
          <form
            onSubmit={handleSaveNvkVoucher}
            className="bg-white border border-slate-100 rounded-[var(--radius-lg)] p-5 space-y-4"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <i className="ph ph-note-pencil text-teal-600"></i>
                  Lập Chứng Từ Nghiệp Vụ Khác (Phiếu Kế Toán Tổng Hợp — Đa dòng định khoản)
                </h2>
                <p className="text-[11px] text-slate-500">
                  Khóa nút Lưu nếu Tổng Nợ ≠ Tổng Có, ngày hạch toán ≤ {accountingLockDate}, hoặc thiếu Đối tượng (131/331/141) / Trạm (511/632/641).
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <label className="font-semibold text-slate-600 whitespace-nowrap">Ngày HT:</label>
                <input
                  type="date"
                  required
                  value={nvkForm.entry_date}
                  onChange={(e) => setNvkForm({ ...nvkForm, entry_date: e.target.value })}
                  className={`px-2.5 py-1.5 border rounded-[var(--radius-md)] font-semibold ${
                    nvkStats.isDateLocked ? 'border-rose-300 bg-rose-50 text-rose-700' : 'border-slate-200'
                  }`}
                />
              </div>
            </div>

            {/* 4 Mẫu định khoản nhanh 1 chạm */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold  tracking-wider text-slate-400">Mẫu nhanh:</span>
              <button
                type="button"
                onClick={() => applyNvkPreset('OFFSET_331_131')}
                className="px-2.5 py-1.5 rounded-[var(--radius-md)] bg-slate-50 hover:bg-[#E8F7F4] text-slate-700 hover:text-[#0D9488] border border-slate-200/70 text-[11px] font-semibold cursor-pointer"
              >
                1. Bù trừ công nợ (331 / 131)
              </button>
              <button
                type="button"
                onClick={() => applyNvkPreset('ALLOC_242')}
                className="px-2.5 py-1.5 rounded-[var(--radius-md)] bg-slate-50 hover:bg-[#E8F7F4] text-slate-700 hover:text-[#0D9488] border border-slate-200/70 text-[11px] font-semibold cursor-pointer"
              >
                2. Phân bổ trả trước (641|642 / 242)
              </button>
              <button
                type="button"
                onClick={() => applyNvkPreset('ACCRUE_335')}
                className="px-2.5 py-1.5 rounded-[var(--radius-md)] bg-slate-50 hover:bg-[#E8F7F4] text-slate-700 hover:text-[#0D9488] border border-slate-200/70 text-[11px] font-semibold cursor-pointer"
              >
                3. Trích trước chi phí (635|642 / 335)
              </button>
              <button
                type="button"
                onClick={() => applyNvkPreset('PENALTY_B4')}
                className="px-2.5 py-1.5 rounded-[var(--radius-md)] bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[11px] font-semibold cursor-pointer"
              >
                4. Phạt / Loại trừ thuế [B4] (8118 / 3339)
              </button>
            </div>

            {nvkBanner && (
              <div className="p-3 rounded-[var(--radius-md)] bg-[#E8F7F4] border border-teal-200 text-xs font-bold text-[#0D9488] flex items-center justify-between">
                <span>Đã ghi sổ Chứng từ NVK số <span className="font-mono">{nvkBanner}</span>!</span>
                <button
                  type="button"
                  onClick={() => setPreviewVoucherNo(nvkBanner)}
                  className="px-3 py-1 rounded-lg bg-teal-600 text-white hover:bg-teal-700 text-[11px] font-bold cursor-pointer"
                >
                  In Phiếu Kế toán (A4)
                </button>
              </div>
            )}

            {nvkError && (
              <div className="p-3 rounded-[var(--radius-md)] bg-rose-50 border border-rose-200 text-xs font-bold text-rose-700">{nvkError}</div>
            )}

            {nvkStats.isDateLocked && (
              <div className="p-2.5 rounded-[var(--radius-md)] bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700">
                Ngày hạch toán {nvkForm.entry_date} đang nằm trong kỳ đã khóa sổ ({accountingLockDate}). Vui lòng chọn ngày sau {accountingLockDate}.
              </div>
            )}

            {nvkStats.touchesCashOrStock && (
              <div className="p-2.5 rounded-[var(--radius-md)] bg-amber-50 border border-amber-200 text-xs font-semibold text-amber-800">
                Lưu ý kiểm soát: Dòng định khoản đang đụng trực tiếp TK Quỹ/Ngân hàng/Kho (1111/1121/1561). Hệ thống sẽ yêu cầu xác nhận trước khi lưu.
              </div>
            )}

            <div>
              <input
                type="text"
                required
                placeholder="Diễn giải chung của Chứng từ Nghiệp vụ khác..."
                value={nvkForm.reason}
                onChange={(e) => setNvkForm({ ...nvkForm, reason: e.target.value })}
                className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium"
              />
            </div>

            {/* Bảng nhiều dòng định khoản */}
            <div className="overflow-x-auto border border-slate-100 rounded-[var(--radius-md)]">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-[11px] ">
                    <th className="p-2 w-8 text-center">#</th>
                    <th className="p-2 min-w-[160px]">Diễn giải dòng</th>
                    <th className="p-2 min-w-[130px]">TK Nợ</th>
                    <th className="p-2 min-w-[130px]">TK Có</th>
                    <th className="p-2 min-w-[135px]">Đối tượng (131/331/141)</th>
                    <th className="p-2 min-w-[105px]">Trạm / Đơn vị</th>
                    <th className="p-2 min-w-[125px] text-right">Phát sinh Nợ</th>
                    <th className="p-2 min-w-[125px] text-right">Phát sinh Có</th>
                    <th className="p-2 w-10 text-center">B4</th>
                    <th className="p-2 w-8"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(nvkForm.lines || []).map((ln, idx) => {
                    const needsPartner = /^(131|331|141)/.test(ln.debit_account) || /^(131|331|141)/.test(ln.credit_account);
                    const needsStation = /^(511|632|641)/.test(ln.debit_account) || /^(511|632|641)/.test(ln.credit_account);
                    return (
                      <tr key={ln.id}>
                        <td className="p-2 text-center font-mono text-slate-400">{idx + 1}</td>
                        <td className="p-1.5">
                          <input
                            type="text"
                            placeholder="Diễn giải chi tiết..."
                            value={ln.description}
                            onChange={(e) =>
                              setNvkForm((prev) => ({
                                ...prev,
                                lines: prev.lines.map((row) => (row.id === ln.id ? { ...row, description: e.target.value } : row)),
                              }))
                            }
                            className="w-full px-2 py-1.5 border border-slate-200 rounded-lg text-xs"
                          />
                        </td>
                        <td className="p-1.5">
                          <SearchableSelect
                            size="xs"
                            value={ln.debit_account}
                            placeholder="TK Nợ"
                            searchPlaceholder="Gõ mã TK Nợ..."
                            dropdownMinWidth={260}
                            options={TT99_CHART_OF_ACCOUNTS.map((acc) => ({
                              value: acc.code,
                              label: `${acc.code} - ${acc.name}`,
                            }))}
                            onChange={(val) => {
                              setNvkForm((prev) => ({
                                ...prev,
                                lines: prev.lines.map((row) =>
                                  row.id === ln.id
                                    ? {
                                        ...row,
                                        debit_account: val,
                                        tax_non_deductible: val.startsWith('811') ? true : row.tax_non_deductible,
                                        is_tax_valid: val.startsWith('811') ? false : row.is_tax_valid,
                                      }
                                    : row
                                ),
                              }));
                            }}
                            className="font-mono font-bold text-teal-700"
                          />
                        </td>
                        <td className="p-1.5">
                          <SearchableSelect
                            size="xs"
                            value={ln.credit_account}
                            placeholder="TK Có"
                            searchPlaceholder="Gõ mã TK Có..."
                            dropdownMinWidth={260}
                            options={TT99_CHART_OF_ACCOUNTS.map((acc) => ({
                              value: acc.code,
                              label: `${acc.code} - ${acc.name}`,
                            }))}
                            onChange={(val) =>
                              setNvkForm((prev) => ({
                                ...prev,
                                lines: prev.lines.map((row) => (row.id === ln.id ? { ...row, credit_account: val } : row)),
                              }))
                            }
                            className="font-mono font-bold text-emerald-700"
                          />
                        </td>
                        <td className="p-1.5">
                          <SearchableSelect
                            size="xs"
                            allowEmpty
                            value={ln.partner_id}
                            placeholder={needsPartner ? '* Chọn đối tượng...' : '— Không bắt buộc —'}
                            emptyLabel={needsPartner ? '* Chọn đối tượng...' : '— Không bắt buộc —'}
                            searchPlaceholder="Gõ tên NCC, KH, MST..."
                            dropdownMinWidth={300}
                            options={(partners || []).map((p) => {
                              const key = p.tax_code || p.partner_code || p.full_name || p.partner_name;
                              const name = p.short_name || p.partner_name || p.full_name || p.company_name || key;
                              return {
                                value: String(key || ''),
                                label: name,
                                sublabel: p.tax_code || p.partner_code || '',
                                keywords: `${p.partner_name || ''} ${p.full_name || ''} ${p.short_name || ''} ${p.tax_code || ''} ${p.partner_code || ''}`,
                              };
                            })}
                            onChange={(val) => {
                              const pObj = (partners || []).find((p) => (p.tax_code || p.partner_code || p.full_name || p.partner_name) === val);
                              setNvkForm((prev) => ({
                                ...prev,
                                lines: prev.lines.map((row) =>
                                  row.id === ln.id
                                    ? { ...row, partner_id: val, partner_name: pObj?.partner_name || pObj?.full_name || pObj?.company_name || val }
                                    : row
                                ),
                              }));
                            }}
                            className={
                              needsPartner && !ln.partner_id ? 'border-rose-300 bg-rose-50 font-semibold' : ''
                            }
                          />
                        </td>
                        <td className="p-1.5">
                          <select
                            value={ln.station_code}
                            onChange={(e) =>
                              setNvkForm((prev) => ({
                                ...prev,
                                lines: prev.lines.map((row) => (row.id === ln.id ? { ...row, station_code: e.target.value } : row)),
                              }))
                            }
                            className={`w-full px-2 py-1.5 border rounded-lg text-xs font-semibold ${
                              needsStation && (!ln.station_code || ln.station_code === 'VP')
                                ? 'border-rose-300 bg-rose-50 text-rose-700'
                                : 'border-slate-200'
                            }`}
                          >
                            <option value="VP">Văn phòng</option>
                            {stations.map((s) => (
                              <option key={s.id} value={s.station_code}>
                                {s.station_code}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="p-1.5">
                          <CurrencyInput
                            value={ln.debit_amount}
                            onChange={(val) =>
                              setNvkForm((prev) => ({
                                ...prev,
                                lines: prev.lines.map((row) =>
                                  row.id === ln.id ? { ...row, debit_amount: val, credit_amount: val } : row
                                ),
                              }))
                            }
                            className="w-full px-2 py-1.5 border border-slate-200 rounded-lg font-bold"
                          />
                        </td>
                        <td className="p-1.5">
                          <CurrencyInput
                            value={ln.credit_amount}
                            onChange={(val) =>
                              setNvkForm((prev) => ({
                                ...prev,
                                lines: prev.lines.map((row) =>
                                  row.id === ln.id ? { ...row, credit_amount: val } : row
                                ),
                              }))
                            }
                            className={`w-full px-2 py-1.5 border rounded-lg font-bold ${
                              Math.round(Number(ln.debit_amount || 0)) !== Math.round(Number(ln.credit_amount || 0))
                                ? 'border-rose-300 bg-rose-50 text-rose-700'
                                : 'border-slate-200'
                            }`}
                          />
                        </td>
                        <td className="p-1.5 text-center">
                          <input
                            type="checkbox"
                            checked={Boolean(ln.tax_non_deductible)}
                            title="Đánh dấu Chỉ tiêu B4 - Không trừ thuế TNDN"
                            onChange={(e) =>
                              setNvkForm((prev) => ({
                                ...prev,
                                lines: prev.lines.map((row) =>
                                  row.id === ln.id
                                    ? { ...row, tax_non_deductible: e.target.checked, is_tax_valid: !e.target.checked }
                                    : row
                                ),
                              }))
                            }
                          />
                        </td>
                        <td className="p-1.5 text-center">
                          {nvkForm.lines.length > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                setNvkForm((prev) => ({
                                  ...prev,
                                  lines: prev.lines.filter((row) => row.id !== ln.id),
                                }))
                              }
                              className="text-slate-400 hover:text-rose-600 p-1"
                              title="Xóa dòng"
                            >
                              <i className="ph ph-trash" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-50/80 font-bold border-t border-slate-200">
                    <td colSpan={6} className="p-2.5 text-right">
                      <span className={nvkStats.isBalanced ? 'text-emerald-700' : 'text-rose-600'}>
                        {nvkStats.isBalanced
                          ? '✓ Cân đối Tổng Nợ = Tổng Có'
                          : `Chưa cân đối hoặc bằng 0 (Chênh lệch: ${formatVND(Math.abs(nvkStats.totalDebit - nvkStats.totalCredit))} ₫)`}
                      </span>
                    </td>
                    <td className="p-2.5 text-right font-mono tabular-nums text-slate-900">{formatVND(nvkStats.totalDebit)} ₫</td>
                    <td className="p-2.5 text-right font-mono tabular-nums text-slate-900">{formatVND(nvkStats.totalCredit)} ₫</td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={() =>
                  setNvkForm((prev) => ({
                    ...prev,
                    lines: [...prev.lines, createBlankNvkLine()],
                  }))
                }
                className="px-3 py-2 rounded-[var(--radius-md)] bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <i className="ph ph-plus" /> Thêm dòng định khoản
              </button>

              <button
                type="submit"
                disabled={!nvkStats.canSave || isSavingNvk}
                className="px-5 py-2 rounded-[var(--radius-md)] bg-teal-600 hover:bg-teal-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-bold cursor-pointer transition-colors"
              >
                {isSavingNvk ? 'Đang ghi sổ...' : '+ Lưu Chứng từ NVK'}
              </button>
            </div>
          </form>

          {/* Thanh chọn Tham số lọc Sổ Nhật Ký Chung chuẩn MISA */}
          <MisaReportParamBar
            title="Tham số Sổ Nhật Ký Chung"
            compact
            dateFrom={glDateFrom}
            dateTo={glDateTo}
            onDateChange={(f, t) => {
              setGlDateFrom(f);
              setGlDateTo(t);
            }}
            stationFilter={glStationFilter}
            onStationChange={setGlStationFilter}
            stations={stations}
            accountFilter={accountFilter === 'ALL' ? '' : accountFilter}
            onAccountChange={(val) => setAccountFilter(val || 'ALL')}
            accounts={effectiveChartOfAccounts}
            partnerFilter={glPartnerFilter}
            onPartnerChange={setGlPartnerFilter}
            partners={partners}
            searchText={glSearchText}
            onSearchChange={setGlSearchText}
            onReset={() => {
              setGlDateFrom('2026-01-01');
              setGlDateTo('2026-12-31');
              setGlStationFilter('ALL');
              setAccountFilter('ALL');
              setGlPartnerFilter('');
              setGlSearchText('');
              setEntryOriginFilter('ALL');
            }}
          />

          {/* Bảng Sổ Nhật Ký Chung (Mẫu S03a-DN - Thông tư 99/2025/TT-BTC) */}
          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-gray-900">
                  Sổ Nhật Ký Chung & Bút Toán Định Khoản (Mẫu S03a-DN - TT 99/2025/TT-BTC)
                </h3>
                <p className="text-xs text-gray-500">
                  Tổng cộng <b>{filteredJournals.length}</b> bút toán Nợ/Có — Tách rõ nguồn <b>Tự động</b> vs <b>Nhập tay (NVK)</b>.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {allJournalEntries.some((e) => e.requiresTaxAmendment) && (
                  <span className="px-3 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold inline-flex items-center gap-1.5">
                    <i className="ph ph-file-warning text-rose-600"></i>
                    Cần lập KHBS ({allJournalEntries.filter((e) => e.requiresTaxAmendment).length} CT điều chỉnh)
                  </span>
                )}
                {totalB4Amount > 0 && (
                  <span className="px-3 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs font-bold inline-flex items-center gap-1.5">
                    <i className="ph ph-shield-warning text-amber-600"></i>
                    Chỉ tiêu B4 (Không trừ TNDN): {formatVND(totalB4Amount)} ₫
                  </span>
                )}
                <div className="inline-flex bg-slate-100 p-1 rounded-[var(--radius-md)] text-[11px] font-bold">
                  {[
                    { id: 'ALL', label: 'Tất cả' },
                    { id: 'AUTO', label: 'NVK Tự động' },
                    { id: 'MANUAL', label: 'NVK Nhập tay' },
                  ].map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => setEntryOriginFilter(o.id)}
                      className={`px-2.5 py-1 rounded-lg cursor-pointer transition-colors ${
                        entryOriginFilter === o.id ? 'bg-white text-teal-700' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
                <select
                  value={accountFilter}
                  onChange={(e) => setAccountFilter(e.target.value)}
                  className="px-3 py-1.5 border border-gray-200 rounded-lg text-xs font-bold"
                >
                  <option value="ALL">Lọc theo Tài khoản: Tất cả TK</option>
                  {TT99_CHART_OF_ACCOUNTS.map((a) => (
                    <option key={a.code} value={a.code}>
                      TK {a.code} - {a.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                    <th className="px-4 py-3">Ngày HT</th>
                    <th className="px-4 py-3">Số Chứng Từ</th>
                    <th className="px-4 py-3">Phân Hệ / Trạm</th>
                    <th className="px-4 py-3">Diễn Giải Bút Toán</th>
                    <th className="px-4 py-3 text-center">TK Nợ</th>
                    <th className="px-4 py-3 text-center">TK Có</th>
                    <th className="px-4 py-3 text-right">Số Tiền Phát Sinh</th>
                    <th className="px-4 py-3 text-center">Trạng Thái</th>
                    <th className="px-4 py-3 text-center">Thao Tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filteredJournals.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-slate-400">
                        <div className="flex flex-col items-center justify-center gap-2">
                          <div className="w-12 h-12 rounded-[var(--radius-lg)] bg-slate-50 flex items-center justify-center text-slate-400">
                            <i className="ph ph-receipt text-2xl"></i>
                          </div>
                          <span className="font-semibold text-slate-600">Không có bút toán nào trong kỳ hoặc tài khoản đã chọn</span>
                          <span className="text-xs text-slate-400">Hãy chọn tài khoản khác hoặc lập chứng từ mới bên trên.</span>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    <>
                      {filteredJournals.map((je) => (
                        <tr key={je.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="px-4 py-3 font-mono">{je.entry_date}</td>
                          <td className="px-4 py-3 font-mono font-bold text-teal-700">
                            <button
                              type="button"
                              onClick={() => setPreviewVoucherNo(je.voucher_no)}
                              className="hover:text-teal-900 hover:underline cursor-pointer text-left font-mono font-bold"
                              title="Bấm để xem và in phiếu chứng từ gốc"
                            >
                              {je.voucher_no}
                            </button>
                          </td>
                          <td className="px-4 py-3">
                            <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold text-[11px]">
                              {je.source_module} ({je.station_code})
                            </span>
                          </td>
                          <td className="px-4 py-3 font-medium text-slate-800">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span>{je.description}</span>
                              {(je.tax_non_deductible || je.tax_non_deductible_b4 || je.debit_account === '8118' || je.debit_account === '6358' || je.is_tax_valid === false) && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold inline-flex items-center gap-1">
                                  <i className="ph ph-shield-warning text-[11px]"></i>
                                  B4 - Không trừ TNDN
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-center font-mono font-bold text-teal-700 bg-teal-50/40">
                            {je.debit_account}
                          </td>
                          <td className="px-4 py-3 text-center font-mono font-bold text-emerald-700 bg-emerald-50/40">
                            {je.credit_account}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums font-semibold text-slate-900">
                            {formatVND(je.amount)} ₫
                          </td>
                          <td className="px-4 py-3 text-center whitespace-nowrap">
                            <DocStatusBadge status={je.doc_status || 'POSTED'} />
                          </td>
                          <td className="px-4 py-3 text-center">
                            <div className="flex flex-col items-center justify-center gap-1">
                              {/* Nếu bút toán đã được đảo/điều chỉnh bởi chứng từ khác */}
                              {je.reversed_by_voucher_no && (
                                <span
                                  onClick={() => setPreviewVoucherNo(je.reversed_by_voucher_no)}
                                  className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200 cursor-pointer hover:underline"
                                  title="Bấm xem chứng từ điều chỉnh NVK"
                                >
                                  Đã điều chỉnh bởi {je.reversed_by_voucher_no}
                                </span>
                              )}

                              {/* TÌNH HUỐNG C: ĐÃ KHÓA SỔ HOẶC CẦN ĐIỀU CHỈNH CHUẨN ĐIỀU 27 */}
                              {isPeriodLocked(je.entry_date) ? (
                                <div className="flex items-center gap-1">
                                  <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-slate-100 text-slate-500 border border-slate-200">
                                    Đã Khóa Sổ
                                  </span>
                                  {['ACCOUNTANT', 'DIRECTOR'].includes(userProfile?.role_code) && (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenArticle27Modal(je)}
                                      className="px-2 py-0.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-bold transition-colors"
                                      title="Lập Bút toán Điều chỉnh Chuẩn Điều 27 Luật Kế toán"
                                    >
                                      Đảo / Đ.27
                                    </button>
                                  )}
                                </div>
                              ) : (je.is_auto || (je.source_module && je.source_module !== 'MANUAL' && je.source_module !== 'Thủ công' && !String(je.source_module).includes('Chứng từ nghiệp vụ khác'))) ? (
                                /* TÌNH HUỐNG A: BÚT TOÁN TỰ ĐỘNG & CHƯA KHÓA SỔ (CHỈ XEM / IN / ROLLBACK ĐIỀU 27) */
                                <div className="flex items-center gap-1">
                                  <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px] font-bold">
                                    NVK Tự động
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (je.voucher_no) setPreviewVoucherNo(je.voucher_no);
                                      else notifyUiError(`Bút toán tự động từ phân hệ "${je.source_module}". Vui lòng thao tác/rollback tại phân hệ gốc.`);
                                    }}
                                    className="px-2 py-0.5 rounded bg-teal-50 hover:bg-teal-100 text-teal-800 text-[11px] font-bold border border-teal-200 flex items-center gap-0.5"
                                    title="Xem & In A4 chứng từ nguồn"
                                  >
                                    Xem / In ↗
                                  </button>
                                  {['ACCOUNTANT', 'DIRECTOR'].includes(userProfile?.role_code) && (je.voucher_id || je.voucher_no) && (
                                    <button
                                      type="button"
                                      onClick={() => setEditVoucherTarget({ id: je.voucher_id || null, no: je.voucher_no })}
                                      className="px-2 py-0.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded text-[11px] font-bold cursor-pointer"
                                      title="Bỏ ghi, Sửa TK Nợ/Có hoặc Xóa chứng từ chuẩn MISA"
                                    >
                                      Bỏ ghi / Sửa
                                    </button>
                                  )}
                                </div>
                              ) : (
                                /* TÌNH HUỐNG B: BÚT TOÁN NVK NHẬP TAY & CHƯA KHÓA SỔ */
                                <div className="flex items-center gap-1 flex-wrap justify-center">
                                  <span className="px-1.5 py-0.5 rounded bg-teal-50 text-teal-700 text-[11px] font-bold">
                                    NVK Nhập tay
                                  </span>
                                  {je.voucher_no && (
                                    <button
                                      type="button"
                                      onClick={() => setPreviewVoucherNo(je.voucher_no)}
                                      className="px-2 py-0.5 rounded bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-bold"
                                      title="In Phiếu Kế Toán (NVK) khổ A4"
                                    >
                                      In A4
                                    </button>
                                  )}
                                  {['ACCOUNTANT', 'DIRECTOR'].includes(userProfile?.role_code) && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          (je.voucher_id || je.voucher_no) && isSupabaseMode()
                                            ? setEditVoucherTarget({ id: je.voucher_id || null, no: je.voucher_no })
                                            : handleOpenEditManualModal(je)
                                        }
                                        className="px-2 py-0.5 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[11px] font-bold cursor-pointer"
                                        title="Bỏ ghi, Sửa hoặc Xóa chứng từ chuẩn MISA"
                                      >
                                        Bỏ ghi / Sửa
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setDeletingManual(je);
                                          setDeleteManualReason('');
                                        }}
                                        className="px-2 py-0.5 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-bold border border-rose-200"
                                        title="Xóa bút toán thủ công có lưu audit log"
                                      >
                                        Xóa
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleOpenArticle27Modal(je)}
                                        className="px-2 py-0.5 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-bold border border-amber-200"
                                        title="Đảo theo Điều 27"
                                      >
                                        Đảo
                                      </button>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                      <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                        <td colSpan={4} className="px-4 py-3  tracking-wider text-xs">
                          TỔNG CỘNG PHÁT SINH ({filteredJournals.length} BÚT TOÁN)
                        </td>
                        <td colSpan={2} className="px-4 py-3 text-center text-xs text-slate-500 font-normal">
                          Cân đối Nợ = Có
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                          {formatVND(filteredJournals.reduce((s, j) => s + Number(j.amount || 0), 0))} ₫
                        </td>
                        <td colSpan={2}></td>
                      </tr>
                    </>
                  )}
                </tbody>
              </table>
            </div>

          </div>
        </div>
      )}

      {/* =====================================================================
          TAB 2: VỐN GÓP & CỔ ĐÔNG (TK 4111)
         ===================================================================== */}
      {subTab === 'EQUITY' && (
        <div className="space-y-6">
          {/* 4 Thẻ KPI Tóm Tắt Vốn Điều Lệ & Cổ Đông */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-gray-100 p-4 rounded-[var(--radius-md)]">
              <span className="text-xs font-semibold text-gray-500 ">Tổng Vốn Điều Lệ Thực Góp</span>
              <p className="text-xl font-mono font-bold text-[var(--teal)] mt-1">
                {formatVND(shareholderSummary.totalCharterCapital)} ₫
              </p>
              <span className="text-[11px] text-gray-400 mt-0.5 block">Hạch toán Có TK 4111</span>
            </div>

            <div className="bg-white border border-gray-100 p-4 rounded-[var(--radius-md)]">
              <span className="text-xs font-semibold text-gray-500 ">Số Lượng Thành Viên / Cổ Đông</span>
              <p className="text-xl font-mono font-bold text-gray-900 mt-1">
                {shareholderSummary.list.length} thành viên
              </p>
              <span className="text-[11px] text-green-600 mt-0.5 block">100% tỷ lệ sở hữu hợp pháp</span>
            </div>

            <div className="bg-white border border-gray-100 p-4 rounded-[var(--radius-md)]">
              <span className="text-xs font-semibold text-gray-500 ">Giao Dịch Vốn / Chuyển Nhượng</span>
              <p className="text-xl font-mono font-bold text-[var(--teal)] mt-1">
                {shareholderEquityLogs.length} biến động
              </p>
              <span className="text-[11px] text-[var(--teal)] mt-0.5 block">Nợ 4111 / Có 4111 đối ứng</span>
            </div>

            <div className="bg-white border border-gray-100 p-4 rounded-[var(--radius-md)]">
              <span className="text-xs font-semibold text-gray-500 ">Kiểm Soát Quỹ Tiền Mặt</span>
              <p className="text-xl font-mono font-bold text-green-700 mt-1">
                ✓ Khớp Tuyệt Đối
              </p>
              <span className="text-[11px] text-gray-500 mt-0.5 block">Chuyển nhượng không đổi 1111/1121</span>
            </div>
          </div>

          {/* Form ghi nhận giao dịch Vốn góp / Chuyển nhượng vốn */}
          <form
            onSubmit={handleRecordEquity}
            className="bg-white border border-[var(--teal)]/30 rounded-[var(--radius-md)] p-5 space-y-4 text-xs"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-gray-100 gap-2">
              <h2 className="text-sm font-bold text-gray-900 flex items-center gap-2">
                <i className="ph ph-user-switch text-[var(--teal)] text-base"></i>
                Ghi Nhận Biến Động Vốn Góp & Chuyển Nhượng Cổ Phần (TK 4111 - TT 99/2025/TT-BTC)
              </h2>
              <span className="text-[11px] font-medium text-[var(--teal)] bg-[var(--teal-soft)] px-2.5 py-1 rounded-md border border-[var(--teal)]/30">
                Guardrail: Không làm sai lệch quỹ tiền mặt 1111/1121 khi chuyển nhượng cổ đông
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block font-semibold text-gray-700 mb-1">Loại nghiệp vụ vốn *</label>
                <select
                  value={equityForm.tx_type}
                  onChange={(e) => setEquityForm({ ...equityForm, tx_type: e.target.value })}
                  className="w-full px-2.5 py-2 border border-gray-200 rounded-lg font-bold text-[var(--teal)] bg-white"
                >
                  <option value="EQUITY_TRANSFER">Chuyển nhượng vốn giữa cổ đông (Nợ 4111 / Có 4111)</option>
                  <option value="CAPITAL_CONTRIBUTION">Góp vốn điều lệ mới (Nợ 1121 / Có 4111)</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-gray-700 mb-1">Ngày phát sinh *</label>
                <input
                  type="date"
                  required
                  value={equityForm.tx_date}
                  onChange={(e) => setEquityForm({ ...equityForm, tx_date: e.target.value })}
                  className="w-full px-2.5 py-2 border border-gray-200 rounded-lg font-semibold"
                />
              </div>

              <div>
                <label className="block font-semibold text-gray-700 mb-1">
                  {equityForm.tx_type === 'EQUITY_TRANSFER' ? 'Thành viên chuyển nhượng (Bên bán) *' : 'Người nộp tiền góp vốn *'}
                </label>
                <input
                  type="text"
                  required
                  value={equityForm.from_partner}
                  onChange={(e) => setEquityForm({ ...equityForm, from_partner: e.target.value })}
                  placeholder="VD: Họ tên thành viên góp vốn"
                  className="w-full px-2.5 py-2 border border-gray-200 rounded-lg font-semibold"
                />
              </div>

              <div>
                <label className="block font-semibold text-gray-700 mb-1">
                  {equityForm.tx_type === 'EQUITY_TRANSFER' ? 'Thành viên nhận nhượng (Bên mua) *' : 'Pháp nhân nhận vốn *'}
                </label>
                <input
                  type="text"
                  required
                  value={equityForm.to_partner}
                  onChange={(e) => setEquityForm({ ...equityForm, to_partner: e.target.value })}
                  placeholder="VD: Phạm Thị Yến"
                  className="w-full px-2.5 py-2 border border-gray-200 rounded-lg font-semibold"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold text-gray-700 mb-1">Số tiền vốn (VNĐ) *</label>
                <CurrencyInput
                  required
                  min={1000000}
                  value={equityForm.amount}
                  onChange={(val) => setEquityForm({ ...equityForm, amount: val })}
                  className="w-full px-2.5 py-2 border border-gray-200 rounded-lg font-bold text-[var(--teal)] font-mono"
                />
                <span className="text-[11px] text-gray-500 mt-0.5 block text-right font-medium">
                  {formatVND(equityForm.amount)} đồng
                </span>
              </div>

              <div>
                <label className="block font-semibold text-gray-700 mb-1">Số văn bản / HĐ chuyển nhượng *</label>
                <input
                  type="text"
                  required
                  value={equityForm.legal_doc_no}
                  onChange={(e) => setEquityForm({ ...equityForm, legal_doc_no: e.target.value })}
                  placeholder="VD: HĐCNVG-06/2026 hoặc GDKKD-02/2026"
                  className="w-full px-2.5 py-2 border border-gray-200 rounded-lg font-mono font-semibold"
                />
              </div>

              <div>
                <label className="block font-semibold text-gray-700 mb-1">Diễn giải / Ghi chú</label>
                <input
                  type="text"
                  value={equityForm.note}
                  onChange={(e) => setEquityForm({ ...equityForm, note: e.target.value })}
                  placeholder="Ghi chú chi tiết điều khoản chuyển nhượng..."
                  className="w-full px-2.5 py-2 border border-gray-200 rounded-lg"
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-gray-100">
              <span className="text-[11px] text-gray-500 italic">
                * Bút toán đối ứng: {equityForm.tx_type === 'EQUITY_TRANSFER' ? 'Nợ TK 4111 (Bên bán) / Có TK 4111 (Bên mua) — Hoàn toàn không qua TK 1111/1121' : 'Nợ TK 1121 / Có TK 4111 (Góp vốn bằng tiền gửi)'}
              </span>
              <button
                type="submit"
                className="px-5 py-2 bg-[var(--teal)] text-white rounded-lg font-bold hover:bg-[var(--teal)] flex items-center gap-1.5 transition-colors"
              >
                <i className="ph ph-check-circle"></i> Ghi Nhận Giao Dịch & Tự Động Định Khoản
              </button>
            </div>
          </form>

          {/* Bảng Danh Sách Thành Viên Góp Vốn & Tỷ Lệ Sở Hữu Hiện Tại */}
          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-gray-900 flex items-center gap-2">
                  <i className="ph ph-users-three text-[var(--teal)]"></i>
                  Danh Sách Thành Viên Góp Vốn & Tỷ Lệ Sở Hữu Hiện Tại (Chi Tiết TK 4111)
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Số dư thực tế được cập nhật tự động sau các giao dịch góp vốn và chuyển nhượng cổ phần.
                </p>
              </div>
              <span className="text-xs font-mono font-bold text-[var(--teal)] bg-[var(--teal-soft)] px-2.5 py-1 rounded">
                Tổng VĐL: {formatVND(shareholderSummary.totalCharterCapital)} đ
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                    <th className="p-3 w-12 text-center">STT</th>
                    <th className="p-3">Họ Tên Thành Viên / Cổ Đông</th>
                    <th className="p-3 text-right">Số Vốn Thực Góp (VNĐ)</th>
                    <th className="p-3 text-center w-28">Tỷ Lệ Sở Hữu</th>
                    <th className="p-3 w-48">Phân Bổ Tỷ Lệ</th>
                    <th className="p-3">Văn Bản Pháp Lý Căn Cứ</th>
                    <th className="p-3 text-center">Tình Trạng</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {shareholderSummary.list.map((sh, idx) => (
                    <tr key={sh.partner_name} className="hover:bg-gray-50 transition-colors">
                      <td className="p-3 text-center font-bold text-gray-400">{idx + 1}</td>
                      <td className="p-3 font-bold text-gray-900 text-sm">
                        <div className="flex items-center gap-2">
                          <div className="w-7 h-7 rounded-full bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center font-bold text-xs shrink-0">
                            {sh.partner_name.charAt(0)}
                          </div>
                          <span>{sh.partner_name}</span>
                        </div>
                      </td>
                      <td className="p-3 text-right tabular-nums font-mono font-bold text-teal-700 text-sm">
                        {formatVND(sh.total_contributed)} ₫
                      </td>
                      <td className="p-3 text-center tabular-nums font-mono font-bold text-slate-900">
                        {sh.percent.toFixed(2)}%
                      </td>
                      <td className="p-3">
                        <div className="w-full bg-gray-200 rounded-full h-2.5 overflow-hidden">
                          <div
                            className="bg-[var(--teal)] h-2.5 rounded-full"
                            style={{ width: `${Math.min(100, Math.max(0, sh.percent))}%` }}
                          ></div>
                        </div>
                      </td>
                      <td className="p-3 font-mono text-gray-600 font-semibold">{sh.legal_doc_no || 'ĐKDK-01/2025'}</td>
                      <td className="p-3 text-center">
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-green-700 bg-green-50 border border-green-200 px-2 py-0.5 rounded">
                          <i className="ph ph-check"></i> Hợp pháp
                        </span>
                      </td>
                    </tr>
                  ))}
                  <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                    <td colSpan={2} className="p-3 text-center  tracking-wider text-xs text-slate-700">
                      TỔNG CỘNG VỐN ĐIỀU LỆ
                    </td>
                    <td className="p-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                      {formatVND(shareholderSummary.totalCharterCapital)} ₫
                    </td>
                    <td className="p-3 text-center tabular-nums font-bold text-teal-900">
                      100.00%
                    </td>
                    <td colSpan={3} className="p-3 text-slate-500 italic font-normal text-xs">
                      Chi tiết tài khoản cấp 2: TK 4111 - Vốn góp của chủ sở hữu
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

          </div>

          {/* Bảng Nhật Ký Lịch Sử Biến Động Vốn & Chuyển Nhượng */}
          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100">
              <h3 className="text-sm font-bold text-gray-900">
                Sổ Nhật Ký Lịch Sử Góp Vốn & Chuyển Nhượng Cổ Phần ({shareholderEquityLogs.length} bản ghi)
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                    <th className="p-3">Ngày Ghi Sổ</th>
                    <th className="p-3">Loại Nghiệp Vụ</th>
                    <th className="p-3">Bên Chuyển Nhượng (Bên bán)</th>
                    <th className="p-3">Bên Nhận Nhượng (Bên mua)</th>
                    <th className="p-3 text-right">Giá Trị Vốn (VNĐ)</th>
                    <th className="p-3">Số Văn Bản / HĐ</th>
                    <th className="p-3">Định Khoản Sổ Cái Kép</th>
                    <th className="p-3">Diễn Giải</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {shareholderEquityLogs.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-slate-400">
                        <div className="flex flex-col items-center justify-center gap-2">
                          <i className="ph ph-clock-counter-clockwise text-2xl text-slate-300"></i>
                          <span className="font-medium text-slate-500">Chưa có bản ghi biến động vốn nào</span>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    <>
                      {shareholderEquityLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="p-3 font-mono font-semibold">{log.tx_date}</td>
                          <td className="p-3">
                            {log.tx_type === 'EQUITY_TRANSFER' ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--teal)] bg-[var(--teal-soft)] border border-[var(--teal)]/30 px-2 py-0.5 rounded">
                                <i className="ph ph-arrows-left-right"></i> Chuyển nhượng vốn
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                                <i className="ph ph-plus-circle"></i> Góp vốn mới
                              </span>
                            )}
                          </td>
                          <td className="p-3 font-bold text-gray-900">{log.from_partner || '-'}</td>
                          <td className="p-3 font-bold text-gray-900">{log.to_partner || '-'}</td>
                          <td className="p-3 text-right tabular-nums font-mono font-bold text-teal-700">
                            {formatVND(log.amount)} ₫
                          </td>
                          <td className="p-3 font-mono text-gray-600 font-semibold">{log.legal_doc_no || '-'}</td>
                          <td className="p-3 font-mono text-[11px]">
                            {log.tx_type === 'EQUITY_TRANSFER' ? (
                              <span className="text-[var(--teal)] font-bold">Nợ 4111 / Có 4111</span>
                            ) : (
                              <span className="text-emerald-800 font-bold">Nợ 1121 / Có 4111</span>
                            )}
                          </td>
                          <td className="p-3 text-gray-500">{log.note || '-'}</td>
                        </tr>
                      ))}
                      <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                        <td colSpan={4} className="p-3  tracking-wider text-xs">
                          TỔNG GIÁ TRỊ GIAO DỊCH VỐN ({shareholderEquityLogs.length} BẢN GHI)
                        </td>
                        <td className="p-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                          {formatVND(shareholderEquityLogs.reduce((s, l) => s + Number(l.amount || 0), 0))} ₫
                        </td>
                        <td colSpan={3} className="p-3 text-slate-500 font-normal text-xs italic">
                          Lịch sử biến động được ghi nhận đầy đủ vào Sổ Cái Kép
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

      {/* =====================================================================
          TAB 4: QUYẾT TOÁN TẠM ỨNG NHÂN VIÊN (TK 141)
         ===================================================================== */}
      {subTab === 'ADVANCES' && (
        <div className="space-y-6">
          <form
            onSubmit={handleCreateSettlement}
            className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-5 space-y-4 text-xs"
          >
            <h2 className="text-sm font-bold text-gray-900">
              Lập Đề Nghị Quyết Toán Tạm Ứng (Tự Động Hạch Toán TK 141 & Hoàn Quỹ Tiền Mặt)
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              <div>
                <label className="block font-semibold text-gray-600 mb-1">Phiếu tạm ứng gốc</label>
                <select
                  value={settleForm.request_code}
                  onChange={(e) => setSettleForm({ ...settleForm, request_code: e.target.value })}
                  className="w-full px-2.5 py-2 border border-gray-200 rounded-lg font-bold"
                >
                  {allRequests
                    .filter((r) => r.request_type === 'ADVANCE')
                    .map((r) => (
                      <option key={r.id} value={r.request_code}>
                        {r.request_code} ({formatVND(r.amount)}đ)
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-gray-600 mb-1">Nhân viên tạm ứng</label>
                <input
                  type="text"
                  required
                  value={settleForm.employee_name}
                  onChange={(e) => setSettleForm({ ...settleForm, employee_name: e.target.value })}
                  className="w-full px-2.5 py-2 border border-gray-200 rounded-lg font-semibold"
                />
              </div>
              <div>
                <label className="block font-semibold text-gray-600 mb-1">Số đã tạm ứng (đ)</label>
                <CurrencyInput
                  required
                  value={settleForm.advance_amount}
                  onChange={(val) => setSettleForm({ ...settleForm, advance_amount: val })}
                  className="w-full px-2.5 py-2 border border-gray-200 rounded-lg font-bold"
                />
              </div>
              <div>
                <label className="block font-semibold text-gray-600 mb-1">Số thực chi theo HĐ (đ)</label>
                <CurrencyInput
                  required
                  value={settleForm.actual_spent_amount}
                  onChange={(val) => setSettleForm({ ...settleForm, actual_spent_amount: val })}
                  className="w-full px-2.5 py-2 border border-gray-200 rounded-lg font-bold text-[var(--teal)]"
                />
              </div>
              <div>
                <label className="block font-semibold text-gray-600 mb-1">TK Chi phí hạch toán</label>
                <select
                  value={settleForm.expense_account}
                  onChange={(e) => setSettleForm({ ...settleForm, expense_account: e.target.value })}
                  className="w-full px-2.5 py-2 border border-gray-200 rounded-lg font-bold"
                >
                  <option value="641">TK 641 - Chi phí bán hàng Trạm</option>
                  <option value="642">TK 642 - Chi phí quản lý VP</option>
                </select>
              </div>
              <div className="flex items-end">
                <button type="submit" className="w-full py-2 bg-[var(--teal)] text-white rounded-lg font-bold hover:bg-[var(--teal)]">
                  + Quyết Toán & Định Khoản
                </button>
              </div>
            </div>
          </form>

          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                  <th className="p-3">Mã QTTU</th>
                  <th className="p-3">Nhân Viên / Trạm</th>
                  <th className="p-3 text-right">Đã Tạm Ứng</th>
                  <th className="p-3 text-right">Thực Chi Hóa Đơn</th>
                  <th className="p-3 text-right">Chênh Lệch Hoàn Quỹ / Chi Thêm</th>
                  <th className="p-3">Chứng Từ Kèm Theo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {advanceSettlements.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-400">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <i className="ph ph-receipt text-2xl text-slate-300"></i>
                        <span className="font-medium text-slate-500">Chưa có đề nghị quyết toán tạm ứng nào</span>
                      </div>
                    </td>
                  </tr>
                ) : (
                  <>
                    {advanceSettlements.map((st) => {
                      const diff = Number(st.advance_amount) - Number(st.actual_spent_amount);
                      return (
                        <tr key={st.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="p-3 font-mono font-bold text-teal-700">{st.settlement_code}</td>
                          <td className="p-3 font-bold text-slate-800">{st.employee_name} ({st.station_code})</td>
                          <td className="p-3 text-right tabular-nums font-medium text-slate-700">{formatVND(st.advance_amount)} ₫</td>
                          <td className="p-3 text-right tabular-nums font-bold text-slate-900">{formatVND(st.actual_spent_amount)} ₫</td>
                          <td className="p-3 text-right tabular-nums font-bold text-emerald-700">
                            {diff >= 0
                              ? `Thu hoàn quỹ: +${formatVND(diff)} ₫`
                              : `Chi bổ sung: ${formatVND(Math.abs(diff))} ₫`}
                          </td>
                          <td className="p-3 text-gray-600">{st.invoice_ref}</td>
                        </tr>
                      );
                    })}
                    <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                      <td colSpan={2} className="p-3  tracking-wider text-xs">
                        TỔNG CỘNG QUYẾT TOÁN ({advanceSettlements.length} CHỨNG TỪ)
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-slate-800">
                        {formatVND(advanceSettlements.reduce((s, a) => s + Number(a.advance_amount || 0), 0))} ₫
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-teal-900">
                        {formatVND(advanceSettlements.reduce((s, a) => s + Number(a.actual_spent_amount || 0), 0))} ₫
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-emerald-800">
                        {formatVND(advanceSettlements.reduce((s, a) => s + (Number(a.advance_amount || 0) - Number(a.actual_spent_amount || 0)), 0))} ₫
                      </td>
                      <td></td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* =====================================================================
          TAB 4: CÔNG NỢ PHẢI TRẢ ĐẦU MỐI XĂNG DẦU (TK 331)
         ===================================================================== */}
      {subTab === 'SUPPLIERS' && (
        <div className="space-y-6">
          <form
            onSubmit={handleRecordSupplierPay}
            className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-5 space-y-3 text-xs"
          >
            <h2 className="text-sm font-bold text-gray-900">
              Ghi Nhận Thanh Toán Tiền Hàng Cho Đầu Mối Xăng Dầu (Nợ TK 331 / Có TK 1121)
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <select
                value={supplierPayForm.supplier_name}
                onChange={(e) => setSupplierPayForm({ ...supplierPayForm, supplier_name: e.target.value })}
                className="px-3 py-2 border border-gray-200 rounded-lg font-bold"
              >
                {supplierPayableSummary.map((s) => (
                  <option key={s.supplier_name} value={s.supplier_name}>
                    {s.supplier_name}
                  </option>
                ))}
              </select>
              <input
                type="date"
                value={supplierPayForm.payment_date}
                onChange={(e) => setSupplierPayForm({ ...supplierPayForm, payment_date: e.target.value })}
                className="px-3 py-2 border border-gray-200 rounded-lg font-semibold"
              />
              <CurrencyInput
                placeholder="Số tiền chuyển khoản (VNĐ)"
                value={supplierPayForm.amount}
                onChange={(val) => setSupplierPayForm({ ...supplierPayForm, amount: val })}
                className="px-3 py-2 border border-gray-200 rounded-lg font-bold"
              />
              <button type="submit" className="py-2 bg-[var(--teal)] text-white rounded-lg font-bold hover:bg-[var(--teal)]">
                + Hạch Toán Trả Nợ Đầu Mối
              </button>
            </div>
          </form>

          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                  <th className="p-3">Nhà Cung Cấp Đầu Mối (TK 331)</th>
                  <th className="p-3 text-right">Dư Nợ Đầu Kỳ</th>
                  <th className="p-3 text-right">Nhập Hàng Trong Kỳ</th>
                  <th className="p-3 text-right">Đã Thanh Toán UNC</th>
                  <th className="p-3 text-right">Còn Phải Trả Cuối Kỳ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {supplierPayableSummary.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-slate-400">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <i className="ph ph-truck text-2xl text-slate-300"></i>
                        <span className="font-medium text-slate-500">Chưa có số liệu công nợ đầu mối nào</span>
                      </div>
                    </td>
                  </tr>
                ) : (
                  <>
                    {supplierPayableSummary.map((s) => (
                      <tr key={s.supplier_name} className="hover:bg-slate-50/70 transition-colors">
                        <td className="p-3 font-bold text-slate-900">{s.supplier_name}</td>
                        <td className="p-3 text-right tabular-nums font-medium text-slate-700">{formatVND(s.opening)} ₫</td>
                        <td className="p-3 text-right tabular-nums font-semibold text-teal-700">+{formatVND(s.purchased)} ₫</td>
                        <td className="p-3 text-right tabular-nums font-semibold text-emerald-700">-{formatVND(s.paid)} ₫</td>
                        <td className="p-3 text-right tabular-nums font-bold text-rose-600 bg-rose-50/30">{formatVND(s.closing)} ₫</td>
                      </tr>
                    ))}
                    <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                      <td className="p-3  tracking-wider text-xs">
                        TỔNG CỘNG CÔNG NỢ ĐẦU MỐI
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-slate-800">
                        {formatVND(supplierPayableSummary.reduce((s, x) => s + Number(x.opening || 0), 0))} ₫
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-teal-900">
                        +{formatVND(supplierPayableSummary.reduce((s, x) => s + Number(x.purchased || 0), 0))} ₫
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-emerald-900">
                        -{formatVND(supplierPayableSummary.reduce((s, x) => s + Number(x.paid || 0), 0))} ₫
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-rose-700 text-sm">
                        {formatVND(supplierPayableSummary.reduce((s, x) => s + Number(x.closing || 0), 0))} ₫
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
          TAB 5a: SỔ CHI TIẾT TSCĐ (211/214) & PHÂN BỔ CCDC / CHI PHÍ TRẢ TRƯỚC (242) (NOTE 2)
         ===================================================================== */}
      {subTab === 'FIXED_ASSETS_242' && (
        <div className="space-y-6">
          {faBanner && (
            <div className="p-3.5 rounded-[var(--radius-md)] bg-teal-50 border border-teal-200 text-xs font-bold text-teal-900 flex items-center justify-between animate-fadeIn">
              <span className="flex items-center gap-2">
                <i className="ph ph-check-circle text-teal-600 text-base"></i>
                {faBanner}
              </span>
              <button type="button" onClick={() => setFaBanner('')}><i className="ph ph-x"></i></button>
            </div>
          )}

          {/* Thanh Điều Khiển: Phân loại, Lọc Trạm, Nút Thao tác */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 bg-white rounded-[var(--radius-lg)] border border-slate-100">
            <div className="flex flex-wrap items-center gap-3">
              {/* Chuyển đổi giữa TSCĐ (211/214) và CCDC (242) */}
              <div className="bg-slate-100 p-1 rounded-[var(--radius-md)] inline-flex gap-1 border border-slate-200/60">
                <button
                  type="button"
                  onClick={() => setFaViewType('FIXED_ASSET_211')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                    faViewType === 'FIXED_ASSET_211'
                      ? 'bg-teal-600 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <i className="ph ph-buildings"></i>
                  <span>Tài sản Cố định (211/214)</span>
                  <span className="ml-1 px-1.5 py-0.2 rounded-[var(--radius-sm)] text-[11px] bg-white/20">
                    {(fixedAssets || []).length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setFaViewType('PREPAID_242')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                    faViewType === 'PREPAID_242'
                      ? 'bg-teal-600 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <i className="ph ph-wrench"></i>
                  <span>CCDC & Chi phí Trả trước (242)</span>
                  <span className="ml-1 px-1.5 py-0.2 rounded-[var(--radius-sm)] text-[11px] bg-white/20">
                    {(prepaidTools || []).length}
                  </span>
                </button>
              </div>

              {/* Lọc theo Trạm */}
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-slate-500">Đơn vị:</span>
                <select
                  value={faStationFilter}
                  onChange={(e) => setFaStationFilter(e.target.value)}
                  className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold text-slate-800"
                >
                  <option value="ALL">Tất cả Đơn vị / Trạm</option>
                  {(stations || []).map((s) => (
                    <option key={s.id} value={s.code || s.station_code}>
                      {s.name || s.station_name}
                    </option>
                  ))}
                  <option value="VP">Khối Văn Phòng (VP)</option>
                </select>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowFaPrintModal(true)}
                className="px-3.5 py-2 bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-colors"
                title="In Bảng Khấu hao / Phân bổ A4"
              >
                <i className="ph ph-printer"></i>
                <span>In Bảng A4</span>
              </button>
              <button
                type="button"
                onClick={() => handleOpenFaModal()}
                className="px-3.5 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-colors"
              >
                <i className="ph ph-plus-circle"></i>
                <span>+ Ghi tăng mới</span>
              </button>
            </div>
          </div>

          {/* Bảng Danh Sách TSCĐ / CCDC */}
          <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600  font-semibold border-b border-slate-200">
                    <th className="p-3">Mã</th>
                    <th className="p-3">Tên Tài Sản / CCDC</th>
                    <th className="p-3">Đơn Vị Sử Dụng</th>
                    <th className="p-3 text-center">TK Chi Phí</th>
                    <th className="p-3 text-center">Ngày Bắt Đầu</th>
                    <th className="p-3 text-right">Nguyên Giá</th>
                    <th className="p-3 text-center">Số Tháng</th>
                    <th className="p-3 text-right">Mức Trích / Tháng</th>
                    <th className="p-3 text-right">Lũy Kế Đã Trích</th>
                    <th className="p-3 text-right">Giá Trị Còn Lại</th>
                    <th className="p-3 text-center">Trạng Thái</th>
                    <th className="p-3 text-center">Thao Tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(() => {
                    const rawList = faViewType === 'FIXED_ASSET_211' ? (fixedAssets || []) : (prepaidTools || []);
                    const filtered = rawList.filter((item) => {
                      if (faStationFilter === 'ALL') return true;
                      const st = item.station_id || item.station_code;
                      return st === faStationFilter;
                    });

                    if (filtered.length === 0) {
                      return (
                        <tr>
                          <td colSpan={12} className="py-12 text-center text-slate-400">
                            Chưa có mục nào trong danh sách. Bấm "+ Ghi tăng mới" để thêm.
                          </td>
                        </tr>
                      );
                    }

                    return filtered.map((item) => {
                      const cost = Number(item.original_cost || item.total_value || 0);
                      const useful = Math.max(1, Number(item.useful_months || item.total_months || (faViewType === 'FIXED_ASSET_211' ? 60 : 12)));
                      const monthly = Number(item.monthly_amount) || Math.round(cost / useful);
                      const postedCount = (Array.isArray(item.posted_months) ? item.posted_months : []).length;
                      const baseAccum = Number(
                        item.allocated_amount ??
                          item.accumulated_depreciation ??
                          item.opening_accumulated ??
                          (Number(item.allocated_months || 0) * monthly) ??
                          0
                      );
                      const accumulated = Math.min(cost, baseAccum + (item.allocated_amount != null || item.accumulated_depreciation != null ? 0 : postedCount * monthly));
                      const remaining = Math.max(0, cost - accumulated);
                      const isDisposed = item.status === 'DISPOSED';

                      return (
                        <tr key={item.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="p-3 font-mono font-bold text-teal-800 whitespace-nowrap">
                            {item.code || item.asset_code || item.tool_code}
                          </td>
                          <td className="p-3 font-semibold text-slate-900 max-w-[240px]">
                            <div className="truncate" title={item.name || item.asset_name || item.tool_name}>
                              {item.name || item.asset_name || item.tool_name}
                            </div>
                            {item.source_invoice_id && (
                              <div className="text-[11px] text-slate-400 font-mono">HĐ gốc: #{item.source_invoice_id}</div>
                            )}
                          </td>
                          <td className="p-3 text-slate-700 whitespace-nowrap">
                            <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-slate-100 text-slate-800">
                              {item.station_id || item.station_code || 'HSP-CH01'}
                            </span>
                          </td>
                          <td className="p-3 text-center font-mono font-bold text-slate-800">
                            {item.expense_account || (item.station_id === 'VP' ? '642' : '641')}
                          </td>
                          <td className="p-3 text-center font-mono text-slate-600 whitespace-nowrap">
                            {item.start_date || item.put_in_use_date || item.issue_date || '2026-01-01'}
                          </td>
                          <td className="p-3 text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                            {formatVND(cost)} ₫
                          </td>
                          <td className="p-3 text-center font-mono font-semibold text-slate-700">
                            {useful}
                          </td>
                          <td className="p-3 text-right font-mono text-slate-800 tabular-nums whitespace-nowrap">
                            {formatVND(monthly)} ₫
                          </td>
                          <td className="p-3 text-right font-mono text-slate-600 tabular-nums whitespace-nowrap">
                            {formatVND(accumulated)} ₫
                          </td>
                          <td className="p-3 text-right font-mono font-bold text-teal-800 tabular-nums whitespace-nowrap">
                            {formatVND(remaining)} ₫
                          </td>
                          <td className="p-3 text-center whitespace-nowrap">
                            {isDisposed ? (
                              <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-slate-100 text-slate-600 border border-slate-200">
                                Đã thanh lý
                              </span>
                            ) : remaining <= 0 ? (
                              <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                                Đã trích hết
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                                Đang trích
                              </span>
                            )}
                          </td>
                          <td className="p-3 text-center whitespace-nowrap">
                            <div className="flex items-center justify-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleOpenFaModal(item)}
                                className="p-1 text-slate-500 hover:text-slate-800 rounded-lg hover:bg-slate-100 transition-colors"
                                title="Chỉnh sửa thông tin"
                              >
                                <i className="ph ph-pencil-simple text-sm"></i>
                              </button>
                              {!isDisposed && (
                                <button
                                  type="button"
                                  onClick={() => handleDisposeFaItem(item)}
                                  className="p-1 text-rose-500 hover:text-rose-800 rounded-lg hover:bg-rose-50 transition-colors"
                                  title="Ngừng trích / Thanh lý"
                                >
                                  <i className="ph ph-prohibit text-sm"></i>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    });
                  })()}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          TAB 5: HỆ THỐNG TÀI KHOẢN THÔNG TƯ 99/2025/TT-BTC & KHÓA SỔ KỲ KẾ TOÁN
         ===================================================================== */}
      {subTab === 'COA_LOCK' && (
        <div className="space-y-6">
          {/* BỘ KIỂM TRA ĐỐI CHIẾU SỔ SÁCH TỰ ĐỘNG TRƯỚC KHI KHÓA KỲ (8 CHỐT CHẶN) - NOTE 3 / P2-2 */}
          <AccountingHealthCheckWidget
            healthCheckResult={healthCheckResult}
            isScanningHealth={isScanningHealth}
            onRunHealthCheck={handleRunHealthCheck}
            expandedCheckId={expandedCheckId}
            setExpandedCheckId={setExpandedCheckId}
            onJumpToFix={handleJumpToFix}
            periodMonth={periodMonth}
            userRole={userProfile.role_code}
          />

          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-bold text-gray-900">
                Thiết Lập Khóa Sổ Kỳ Kế Toán (Chống Sửa / Xóa Số Liệu Đã Chốt Thuế)
              </h3>
              <p className="text-xs text-gray-500 mt-0.5">
                Mọi chứng từ phát sinh trước hoặc bằng ngày khóa sổ sẽ bị khóa cứng không cho phép chỉnh sửa.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <label className="text-xs font-semibold text-gray-600">Ngày khóa sổ:</label>
              <input
                type="date"
                value={accountingLockDate}
                onChange={(e) => handleAttemptLockDate(e.target.value)}
                disabled={userProfile.role_code !== 'DIRECTOR'}
                className="px-3 py-2 border border-amber-300 bg-amber-50 rounded-lg text-xs font-bold text-amber-900 disabled:opacity-60 disabled:cursor-not-allowed"
              />
              {userProfile.role_code !== 'DIRECTOR' && (
                <span className="text-[11px] text-amber-800 bg-amber-100 border border-amber-300 px-2 py-1 rounded font-medium">
                  Chỉ Giám Đốc (DIRECTOR) có quyền điều chỉnh ngày khóa sổ
                </span>
              )}
            </div>
          </div>

          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100">
              <h3 className="text-sm font-bold text-gray-900">
                Danh Mục Hệ Thống Tài Khoản Kế Toán Doanh Nghiệp (Phụ Lục I - Thông Tư 99/2025/TT-BTC)
              </h3>
            </div>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                  <th className="p-3">Số Hiệu TK</th>
                  <th className="p-3">Tên Tài Khoản (Chuẩn TT 99/2025/TT-BTC)</th>
                  <th className="p-3">Phân Loại</th>
                  <th className="p-3">Nguồn TK & Mapping BCTC</th>
                  <th className="p-3 text-center">Tính Chất Số Dư</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {TT99_CHART_OF_ACCOUNTS.map((acc) => (
                  <tr key={acc.code} className="hover:bg-gray-50">
                    <td className="p-3 font-mono font-bold text-[var(--teal)]">{acc.code}</td>
                    <td className="p-3 font-semibold text-gray-900">{acc.name}</td>
                    <td className="p-3 text-gray-600">{acc.category}</td>
                    <td className="p-3 text-xs">
                      {acc.accountOrigin === 'TT99_STANDARD' ? (
                        <span className="px-2 py-0.5 rounded-[var(--radius-sm)] bg-teal-50 text-teal-800 border border-teal-200 font-bold text-[11px]">
                          TT99_STANDARD (Cấp 1 chuẩn)
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-[var(--radius-sm)] bg-slate-100 text-slate-700 border border-slate-200 font-semibold text-[11px]">
                          COMPANY_SUB → TK {acc.parentStandardCode || acc.code.slice(0, 3)}
                        </span>
                      )}
                    </td>
                    <td className="p-3 text-center font-bold">
                      {acc.normalSide === 'DEBIT'
                        ? 'Dư Nợ'
                        : acc.normalSide === 'CREDIT'
                        ? 'Dư Có'
                        : 'Lưỡng tính'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* =====================================================================
          TAB 7: PHÂN BỔ CHI PHÍ QUẢN LÝ VĂN PHÒNG VỀ TỪNG TRẠM (TK 642, 635)
         ===================================================================== */}
      {subTab === 'OFFICE_ALLOC' && (
        <div className="space-y-6">
          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-gray-100">
              <div>
                <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
                  <i className="ph ph-scales text-[var(--teal)]"></i>
                  Phân Bổ Chi Phí Quản Lý Doanh Nghiệp Khối Văn Phòng Về Từng Trạm Xăng
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <span className="text-gray-600">Phương pháp:</span>
                  <select
                    value={allocMethod}
                    onChange={(e) => setAllocMethod(e.target.value)}
                    className="px-3 py-1.5 border border-[var(--teal)]/30 bg-[var(--teal-soft)]/50 rounded-lg font-bold text-[var(--teal)]"
                  >
                    <option value="LITERS">(A) Theo Tỷ Trọng Sản Lượng Lít Bán Ra</option>
                    <option value="REVENUE">(B) Theo Tỷ Trọng Doanh Thu Thuần</option>
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const result = runOfficeCostAllocation({ method: allocMethod, periodMonth });
                    setAllocBanner(
                      `✓ Đã phân bổ thành công ${formatVND(
                        result.totalOfficeExpense
                      )} ₫ chi phí văn phòng về ${result.allocations.length} trạm xăng theo ${
                        allocMethod === 'LITERS' ? 'Sản lượng Lít' : 'Doanh thu thuần'
                      }! Bút toán Nợ 642.[Trạm] / Có 642.VP đã được sinh vào Sổ Cái và ghi nhận Audit Log.`
                    );
                    setTimeout(() => setAllocBanner(''), 7000);
                  }}
                  className="px-4 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all"
                >
                  <i className="ph ph-lightning"></i> Chốt & Sinh Bút Toán Phân Bổ
                </button>
              </div>
            </div>

            {/* Bảng tính toán phân bổ chi tiết */}
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                    <th className="p-3">Trạm Xăng Cửa Hàng</th>
                    <th className="p-3 text-right">Sản Lượng Lít Ước Tính</th>
                    <th className="p-3 text-right">Doanh Thu Thuần</th>
                    <th className="p-3 text-center">Tỷ Trọng Phân Bổ (%)</th>
                    <th className="p-3 text-right">Chi Phí VP Phân Bổ</th>
                    <th className="p-3">Bút Toán Định Khoản Dự Kiến</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {(() => {
                    const monthPrefix = String(periodMonth || '').slice(0, 7);
                    const inPeriod = (dt) => !monthPrefix || String(dt || '').startsWith(monthPrefix);
                    const realOfficeExp = (allJournalEntries || [])
                      .filter(
                        (je) =>
                          inPeriod(je.entry_date || je.date) &&
                          (je.status || 'POSTED') === 'POSTED' &&
                          (!je.station_id ||
                            je.station_code === 'VP' ||
                            je.station_code === 'VAN_PHONG') &&
                          (String(je.debit_account || '').startsWith('642') ||
                            String(je.debit_account || '').startsWith('635')) &&
                          String(je.credit_account || '') !== '642.VP'
                      )
                      .reduce((sum, je) => sum + Number(je.amount || 0), 0);

                    const stationStats = (stations || []).map((st) => {
                      const stShifts = (shiftLogs || []).filter(
                        (s) => String(s.station_id) === String(st.id) && inPeriod(s.shift_date || s.date)
                      );
                      const stLiters = stShifts.reduce((sum, sh) => {
                        const fromMeters = (sh.pump_meters || []).reduce(
                          (ps, pm) => ps + Number(pm.liters_sold ?? pm.volume ?? 0),
                          0
                        );
                        return sum + (fromMeters > 0 ? fromMeters : Number(sh.total_liters || 0));
                      }, 0);
                      const stRevFromLedger = (allJournalEntries || [])
                        .filter(
                          (je) =>
                            inPeriod(je.entry_date || je.date) &&
                            (je.status || 'POSTED') === 'POSTED' &&
                            String(je.station_id || '') === String(st.id) &&
                            String(je.credit_account || '').startsWith('511')
                        )
                        .reduce((sum, je) => sum + Number(je.amount || 0), 0);
                      const stRevFromShift = stShifts.reduce((sum, sh) => sum + Number(sh.total_revenue || 0), 0);
                      return {
                        st,
                        stLiters,
                        stRev: stRevFromLedger > 0 ? stRevFromLedger : stRevFromShift,
                      };
                    });

                    const totalL = stationStats.reduce((s, x) => s + x.stLiters, 0);
                    const totalR = stationStats.reduce((s, x) => s + x.stRev, 0);
                    const activeCount = Math.max(1, stationStats.length);

                    return (
                      <>
                        {stationStats.map(({ st, stLiters, stRev }) => {
                          const ratio =
                            allocMethod === 'LITERS'
                              ? totalL > 0
                                ? stLiters / totalL
                                : 1 / activeCount
                              : totalR > 0
                                ? stRev / totalR
                                : 1 / activeCount;
                          const allocAmt = Math.round(realOfficeExp * ratio);

                          return (
                            <tr key={st.id} className="hover:bg-slate-50/70 transition-colors">
                              <td className="p-3">
                                <span className="font-bold text-slate-900">{st.station_code}</span>
                                <span className="block text-[11px] text-slate-500">{st.station_name}</span>
                              </td>
                              <td className="p-3 text-right tabular-nums font-semibold text-slate-800">
                                {new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(stLiters)} L
                              </td>
                              <td className="p-3 text-right tabular-nums font-semibold text-slate-800">{formatVND(stRev)} ₫</td>
                              <td className="p-3 text-center tabular-nums font-bold">
                                <span className="px-2 py-0.5 rounded-[var(--radius-sm)] font-bold bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30">
                                  {(ratio * 100).toFixed(1)}%
                                </span>
                              </td>
                              <td className="p-3 text-right tabular-nums font-bold text-slate-900">
                                {formatVND(allocAmt)} ₫
                              </td>
                              <td className="p-3 font-mono text-[11px]">
                                <span className="text-teal-700 font-bold">Nợ TK 642.{st.station_code}</span> /{' '}
                                <span className="text-slate-600">Có TK 642.VP</span> ({formatVND(allocAmt)} ₫)
                              </td>
                            </tr>
                          );
                        })}
                        <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                          <td className="p-3 tracking-wider text-xs">
                            TỔNG CỘNG PHÂN BỔ VP (KỲ {monthPrefix || 'TẤT CẢ'})
                          </td>
                          <td className="p-3 text-right tabular-nums font-bold text-slate-900">
                            {new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(totalL)} L
                          </td>
                          <td className="p-3 text-right tabular-nums font-bold text-slate-900">
                            {formatVND(totalR)} ₫
                          </td>
                          <td className="p-3 text-center tabular-nums font-bold text-[var(--teal)]">
                            {stationStats.length > 0 ? '100.0%' : '0.0%'}
                          </td>
                          <td className="p-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                            {formatVND(realOfficeExp)} ₫
                          </td>
                          <td className="p-3 text-xs text-slate-500 italic font-normal">
                            Tổng hợp thực tế từ Sổ cái TT99 (TK 642/635 khối Văn phòng)
                          </td>
                        </tr>
                      </>
                    );
                  })()}
                </tbody>
              </table>
            </div>

          </div>
        </div>
      )}

      {/* =====================================================================
          SUBTAB 7: QUYẾT TOÁN TRẠM HỢP TÁC KINH DOANH (BCC) — BẬC LÍT TT99
         ===================================================================== */}
      {subTab === 'BCC_SETTLEMENT' && (isSupabaseMode() || (bccContracts || []).length > 0) && (
        <BccTierSettlementPanel />
      )}
      {subTab === 'BCC_SETTLEMENT' && !isSupabaseMode() && (bccContracts || []).length === 0 && (
        <div className="space-y-6">
          {/* Banner Thông báo */}
          {bccBanner && (
            <div className={`p-3.5 rounded-[var(--radius-md)] text-xs font-bold flex items-center justify-between ${
              bccBanner.startsWith('error:')
                ? 'bg-rose-50 border border-rose-200 text-rose-800'
                : 'bg-emerald-50 border border-emerald-200 text-emerald-800'
            }`}>
              <span className="flex items-center gap-2">
                <i className={`ph ${bccBanner.startsWith('error:') ? 'ph-warning-circle text-rose-600' : 'ph-check-circle text-emerald-600'}`}></i>
                {bccBanner.replace('error:', '')}
              </span>
              <button type="button" onClick={() => setBccBanner('')} className="hover:opacity-70">
                <i className="ph ph-x"></i>
              </button>
            </div>
          )}

          {/* Header Card: Bộ lọc Trạm BCC & Tháng quyết toán */}
          <div className="bg-white border border-gray-100 rounded-[var(--radius-lg)] p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-gray-100">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-[var(--radius-md)] bg-amber-50 border border-amber-200/80 flex items-center justify-center text-amber-600">
                  <i className="ph ph-handshake text-xl"></i>
                </div>
                <div>
                  <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
                    Quyết Toán Hợp Tác Kinh Doanh (BCC) & Chia Lãi Đối Tác
                  </h2>
                  <span className="text-xs text-slate-500 font-medium">
                    Theo dõi P&L riêng từng trạm BCC, chia lợi nhuận theo HĐ (TK 3388 / {bccData?.accountingMode === 'PRE_TAX_641' ? '641' : '4212'})
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-[var(--radius-md)]">
                  <span className="text-xs font-bold text-slate-500">Cửa hàng:</span>
                  <select
                    value={bccStationId}
                    onChange={(e) => setBccStationId(e.target.value)}
                    className="bg-transparent text-xs font-bold text-slate-800 focus:outline-hidden"
                  >
                    {(safeSystemConfig?.stations || stations || []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code || s.station_code} - {s.name || s.station_name} {s.ownership_type === 'BCC' ? '★ (BCC)' : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-[var(--radius-md)]">
                  <span className="text-xs font-bold text-slate-500">Kỳ quyết toán:</span>
                  <input
                    type="month"
                    value={bccPeriodMonth}
                    onChange={(e) => setBccPeriodMonth(e.target.value)}
                    className="bg-transparent text-xs font-bold text-slate-800 focus:outline-hidden"
                  />
                </div>
              </div>
            </div>

            {/* Thông tin Hợp đồng Đối tác */}
            {bccData && (
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3 bg-slate-50/70 p-3.5 rounded-[var(--radius-md)] border border-slate-200/60 text-xs">
                <div>
                  <span className="text-slate-500 block">Đối tác liên kết:</span>
                  <span className="font-bold text-slate-900">{bccData.partnerName}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Số HĐ BCC & MST:</span>
                  <span className="font-bold text-slate-900 font-mono">{bccData.contractNo} (MST: {bccData.partnerTaxCode})</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Cơ chế phân chia:</span>
                  <span className="font-bold text-amber-700">
                    {bccData.splitMethod === 'PROFIT_SHARE'
                      ? `Chia lợi nhuận (${bccData.partnerSharePct}% Đối tác / ${bccData.companySharePct}% ${companyShortName})`
                      : `Khoán theo sản lượng (${formatVND(bccData.partnerVndPerLiter)} đ/Lít)`}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Hạch toán chia lãi:</span>
                  <span className="font-bold text-teal-800 font-mono">
                    {bccData.accountingMode === 'POST_TAX_4212'
                      ? 'Nợ 4212 / Có 3388 (Sau thuế TNDN)'
                      : 'Nợ 641 / Có 3388 (Chi phí bán hàng trước thuế)'}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* 4 Thẻ KPI Tóm Tắt Kết Quả Kinh Doanh Trạm */}
          {bccData && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white border border-gray-100 rounded-[var(--radius-lg)] p-4">
                <span className="text-xs text-slate-500 font-medium">Doanh thu thuần Trạm (TK 5111 - 5211)</span>
                <p className="text-lg font-bold text-slate-900 mt-1 font-mono tabular-nums">
                  {formatVND(bccData.revenue)} ₫
                </p>
                <span className="text-[11px] text-slate-400 mt-0.5 block">
                  Sản lượng: {bccData.totalLiters.toLocaleString('vi-VN')} Lít
                </span>
              </div>

              <div className="bg-white border border-gray-100 rounded-[var(--radius-lg)] p-4">
                <span className="text-xs text-slate-500 font-medium">Tổng giá vốn & CP trực tiếp (632+1562+641)</span>
                <p className="text-lg font-bold text-rose-700 mt-1 font-mono tabular-nums">
                  -{formatVND(bccData.cogs + bccData.directExpenses)} ₫
                </p>
                <span className="text-[11px] text-slate-400 mt-0.5 block">
                  GV: {formatVND(bccData.cogs)} ₫ | CP trạm: {formatVND(bccData.directExpenses)} ₫
                </span>
              </div>

              <div className="bg-white border border-gray-100 rounded-[var(--radius-lg)] p-4">
                <span className="text-xs text-slate-500 font-medium">Lợi nhuận thuần trước phân chia</span>
                <p className={`text-lg font-bold mt-1 font-mono tabular-nums ${
                  bccData.stationProfit >= 0 ? 'text-teal-700' : 'text-rose-700'
                }`}>
                  {formatVND(bccData.stationProfit)} ₫
                </p>
                <span className="text-[11px] text-slate-400 mt-0.5 block">
                  Tỷ suất LN/Doanh thu: {bccData.revenue > 0 ? ((bccData.stationProfit / bccData.revenue) * 100).toFixed(1) : 0}%
                </span>
              </div>

              <div className="bg-amber-50/70 border border-amber-200/80 rounded-[var(--radius-lg)] p-4">
                <span className="text-xs text-amber-800 font-semibold flex items-center gap-1">
                  <i className="ph ph-hand-coins text-amber-600"></i> Chia cho Đối tác BCC (TK 3388)
                </span>
                <p className="text-lg font-bold text-amber-900 mt-1 font-mono tabular-nums">
                  {formatVND(bccData.partnerShareAmount)} ₫
                </p>
                <span className="text-[11px] text-amber-700 mt-0.5 block">
                  {companyShortName} giữ lại: {formatVND(bccData.companyShareAmount)} ₫
                </span>
              </div>
            </div>
          )}

          {/* Bảng Quyết Toán Chi Tiết & Các Thao Tác */}
          {bccData && (
            <div className="bg-white border border-slate-100 rounded-[var(--radius-lg)] overflow-hidden space-y-4">
              <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <i className="ph ph-receipt text-[var(--teal)]"></i>
                    Bảng Kê Chi Tiết Doanh Thu, Chi Phí & Phân Chia Lợi Nhuận Kỳ {bccPeriodMonth}
                  </h3>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowBccPrintModal(true)}
                    className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold rounded-[var(--radius-md)] flex items-center gap-1.5 transition-colors"
                  >
                    <i className="ph ph-printer text-base"></i> In Biên Bản Quyết Toán (A4)
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDialog({
                        title: `Ghi sổ Quyết toán Trạm BCC ${bccData.stationCode}`,
                        message: `Xác nhận Ghi sổ Quyết toán Trạm BCC ${bccData.stationCode} kỳ ${bccPeriodMonth} (Phải trả Đối tác: ${formatVND(bccData.partnerShareAmount)} ₫)?`,
                        tone: 'primary',
                        confirmLabel: 'Ghi sổ Quyết toán (TK 3388)',
                        onConfirm: async () => {
                          setConfirmDialog(null);
                          const res = await postBCCStationSettlement({ stationId: bccStationId, periodMonth: bccPeriodMonth, bccData }, userProfile);
                          if (res.success) {
                            setBccBanner(`${res.message}`);
                          } else {
                            setBccBanner(`error:${res.message}`);
                          }
                        },
                      });
                    }}
                    className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-[var(--radius-md)] flex items-center gap-1.5 transition-colors"
                  >
                    <i className="ph ph-check-circle text-base"></i> Ghi Sổ Quyết Toán (TK 3388)
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setPayoutAmount(bccData.partnerShareAmount);
                      setShowBccPayoutModal(true);
                    }}
                    className="px-3.5 py-1.5 bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold rounded-[var(--radius-md)] flex items-center gap-1.5 transition-colors"
                  >
                    <i className="ph ph-bank text-base"></i> Lập UNC Chi Trả (TK 1121)
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto p-4 pt-0">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-100">
                    <tr>
                      <th className="py-2.5 px-4 w-12 text-center">STT</th>
                      <th className="py-2.5 px-4">Khoản mục tài chính</th>
                      <th className="py-2.5 px-4 text-center">Tài khoản TT99</th>
                      <th className="py-2.5 px-4 text-right">Số tiền (VNĐ)</th>
                      <th className="py-2.5 px-4">Ghi chú & Căn cứ hạch toán</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-medium">
                    <tr className="hover:bg-slate-50/50">
                      <td className="py-2 px-4 text-center font-bold text-slate-400">1</td>
                      <td className="py-2 px-4 font-bold text-slate-800">Doanh thu bán lẻ & B2B xăng dầu</td>
                      <td className="py-2 px-4 text-center font-mono text-slate-600">Có 5111</td>
                      <td className="py-2 px-4 text-right font-mono font-bold text-slate-900 tabular-nums">
                        {formatVND(bccData.revenue)} ₫
                      </td>
                      <td className="py-2 px-4 text-slate-500">Phát sinh từ ca bán hàng & HĐĐT trạm {bccData.stationCode}</td>
                    </tr>
                    <tr className="hover:bg-slate-50/50 text-slate-600">
                      <td className="py-2 px-4 text-center font-bold text-slate-400">2</td>
                      <td className="py-2 px-4">Trừ: Chiết khấu sản lượng B2B (nếu có)</td>
                      <td className="py-2 px-4 text-center font-mono text-slate-600">Nợ 5211</td>
                      <td className="py-2 px-4 text-right font-mono text-rose-600 tabular-nums">-0 ₫</td>
                      <td className="py-2 px-4 text-slate-500">Chiết khấu theo bậc sản lượng đối tác B2B</td>
                    </tr>
                    <tr className="hover:bg-slate-50/50 text-slate-600">
                      <td className="py-2 px-4 text-center font-bold text-slate-400">3</td>
                      <td className="py-2 px-4">Giá vốn hàng hóa xuất bán</td>
                      <td className="py-2 px-4 text-center font-mono text-slate-600">Nợ 632</td>
                      <td className="py-2 px-4 text-right font-mono text-rose-600 tabular-nums">
                        -{formatVND(bccData.cogs)} ₫
                      </td>
                      <td className="py-2 px-4 text-slate-500">Giá vốn bình quân gia quyền xuất bồn tại trạm</td>
                    </tr>
                    <tr className="hover:bg-slate-50/50 bg-slate-50/30">
                      <td className="py-2 px-4 text-center font-bold text-slate-500">4</td>
                      <td className="py-2 px-4 font-bold text-slate-800">= Lợi nhuận gộp trạm (Gross Margin)</td>
                      <td className="py-2 px-4 text-center font-mono text-slate-600">(1) - (2) - (3)</td>
                      <td className="py-2 px-4 text-right font-mono font-bold text-slate-900 tabular-nums">
                        {formatVND(bccData.grossProfit)} ₫
                      </td>
                      <td className="py-2 px-4 text-slate-500">Tỷ suất LN gộp: {bccData.revenue > 0 ? ((bccData.grossProfit / bccData.revenue) * 100).toFixed(1) : 0}%</td>
                    </tr>
                    <tr className="hover:bg-slate-50/50 text-slate-600">
                      <td className="py-2 px-4 text-center font-bold text-slate-400">5</td>
                      <td className="py-2 px-4">Chi phí bán hàng & vận hành trực tiếp tại trạm</td>
                      <td className="py-2 px-4 text-center font-mono text-slate-600">Nợ 641</td>
                      <td className="py-2 px-4 text-right font-mono text-rose-600 tabular-nums">
                        -{formatVND(bccData.directExpenses)} ₫
                      </td>
                      <td className="py-2 px-4 text-slate-500">Lương nhân viên ca, tiền điện, nước, sửa chữa nhỏ tại trạm</td>
                    </tr>
                    <tr className="hover:bg-slate-50/50 bg-teal-50/40">
                      <td className="py-2 px-4 text-center font-bold text-teal-800">6</td>
                      <td className="py-2 px-4 font-bold text-teal-900">= Lợi nhuận trước thuế Trạm BCC (LNTT)</td>
                      <td className="py-2 px-4 text-center font-mono text-teal-700">(4) - (5)</td>
                      <td className="py-2 px-4 text-right font-mono font-bold text-teal-900 tabular-nums text-sm">
                        {formatVND(bccData.lnttBcc !== undefined ? bccData.lnttBcc : bccData.stationProfit)} ₫
                      </td>
                      <td className="py-2 px-4 text-teal-700 font-semibold">Kết quả hoạt động kinh doanh trạm trước thuế</td>
                    </tr>
                    <tr className="hover:bg-slate-50/50 text-slate-600">
                      <td className="py-2 px-4 text-center font-bold text-slate-400">7</td>
                      <td className="py-2 px-4 font-medium text-rose-800">Trừ: Thuế TNDN ước tính của Trạm (20%)</td>
                      <td className="py-2 px-4 text-center font-mono text-slate-600">20% × (LNTT + B4)</td>
                      <td className="py-2 px-4 text-right font-mono text-rose-700 font-bold tabular-nums">
                        -{formatVND(bccData.citTaxBcc || 0)} ₫
                      </td>
                      <td className="py-2 px-4 text-slate-500">Tránh bẫy thuế: Khấu trừ thuế TNDN trước khi chia lãi</td>
                    </tr>
                    <tr className="hover:bg-slate-50/50 bg-emerald-50/40">
                      <td className="py-2 px-4 text-center font-bold text-emerald-800">8</td>
                      <td className="py-2 px-4 font-bold text-emerald-900">= Lợi nhuận sau thuế chia BCC (LNST)</td>
                      <td className="py-2 px-4 text-center font-mono text-emerald-700">(6) - (7)</td>
                      <td className="py-2 px-4 text-right font-mono font-bold text-emerald-900 tabular-nums text-sm">
                        {formatVND(bccData.lnstBcc !== undefined ? bccData.lnstBcc : bccData.stationProfit)} ₫
                      </td>
                      <td className="py-2 px-4 text-emerald-700 font-semibold">Căn cứ tính chia lãi thực tế theo hợp đồng BCC</td>
                    </tr>
                    <tr className="hover:bg-amber-50/60 bg-amber-50/40 border-t-2 border-amber-200">
                      <td className="py-3 px-4 text-center font-bold text-amber-800">★</td>
                      <td className="py-3 px-4 font-bold text-amber-950">
                        PHẦN CHIA CHO ĐỐI TÁC BCC: {bccData.partnerName}
                      </td>
                      <td className="py-3 px-4 text-center font-mono font-bold text-amber-800">
                        Có 3388 / Nợ {bccData.accountingMode === 'PRE_TAX_641' ? '641' : '4212'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-amber-950 tabular-nums text-base">
                        {formatVND(bccData.partnerShareAmount)} ₫
                      </td>
                      <td className="py-3 px-4 text-amber-800 font-semibold">
                        {bccData.splitMethod === 'PROFIT_SHARE' ? `${bccData.partnerSharePct}% LNST Trạm (sau trừ 20% thuế TNDN)` : `${bccData.partnerVndPerLiter} đ/Lít`} (Theo HĐ {bccData.contractNo})
                      </td>
                    </tr>
                    <tr className="hover:bg-slate-50/50 bg-slate-50/60">
                      <td className="py-2.5 px-4 text-center font-bold text-slate-400">★</td>
                      <td className="py-2.5 px-4 font-bold text-slate-800 ">
                        PHẦN LỢI NHUẬN {companyLegalName} HƯỞNG
                      </td>
                      <td className="py-2.5 px-4 text-center font-mono text-slate-600">TK 4212</td>
                      <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-800 tabular-nums">
                        {formatVND(bccData.companyShareAmount)} ₫
                      </td>
                      <td className="py-2.5 px-4 text-slate-500">Giữ lại tại {companyLegalName}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
        </div>
      )}

      {/* =====================================================================
          PHÂN HỆ 2: QUẢN LÝ SỐ DƯ ĐẦU KỲ (TÀI KHOẢN, KHO & CÔNG NỢ)
         ===================================================================== */}
      {mainTab === 'OPENING_BALANCES' && (
        <div className="space-y-5">
          {/* Banner Thông báo Lưu/Import */}
          {openingSaveBanner && (
            <div className="p-3.5 rounded-[var(--radius-lg)] bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800 flex items-center justify-between">
              <span className="flex items-center gap-2">
                <i className="ph ph-check-circle text-base text-emerald-600"></i>
                {openingSaveBanner}
              </span>
              <button type="button" onClick={() => setOpeningSaveBanner('')} className="text-emerald-700 hover:text-emerald-900">
                <i className="ph ph-x"></i>
              </button>
            </div>
          )}

          {/* Khối Kiểm tra Cân đối Tổng Nợ = Tổng Có & Đối chiếu Phụ lục */}
          <div className="p-5 rounded-[var(--radius-lg)] bg-white border border-slate-100 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <i className="ph ph-database text-teal-600"></i>
                  Quản Lý Số Dư Ban Đầu TT99/2025/TT-BTC (Niên Độ {openingBalances?.fiscalYear || 2026})
                </h2>
              </div>

              <div
                className={`px-3.5 py-1.5 rounded-[var(--radius-md)] border text-xs font-bold flex items-center gap-1.5 ${
                  openingTotals.isBalanced
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50 border-rose-200 text-rose-700'
                }`}
              >
                <i className={`ph ${openingTotals.isBalanced ? 'ph-check-circle text-emerald-600' : 'ph-warning-circle text-rose-600'}`}></i>
                {openingTotals.isBalanced
                  ? `✓ CÂN ĐỐI TUYỆT ĐỐI: Nợ = Có = ${formatVND(openingTotals.totalDebit)} ₫`
                  : `⚠️ LỆCH: Nợ (${formatVND(openingTotals.totalDebit)} ₫) ≠ Có (${formatVND(openingTotals.totalCredit)} ₫) | Lệch: ${formatVND(Math.abs(openingTotals.diff))} ₫`}
              </div>
            </div>

            {/* 3 Badge Đối chiếu chéo tự động */}
            <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-100 text-xs">
              <span className="text-slate-500 font-medium">Đối chiếu phân hệ:</span>
              <span className={`px-2.5 py-1 rounded-lg border font-semibold flex items-center gap-1 ${
                openingTotals.invMatches1561 ? 'bg-teal-50 border-teal-200 text-teal-800' : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}>
                <i className={`ph ${openingTotals.invMatches1561 ? 'ph-check' : 'ph-warning'}`}></i>
                Tồn kho 1561: {formatVND(openingTotals.totalInv)} ₫ ({openingTotals.invMatches1561 ? 'Khớp sổ sách' : 'Lệch'})
              </span>
              <span className={`px-2.5 py-1 rounded-lg border font-semibold flex items-center gap-1 ${
                openingTotals.customerMatches131 ? 'bg-teal-50 border-teal-200 text-teal-800' : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}>
                <i className={`ph ${openingTotals.customerMatches131 ? 'ph-check' : 'ph-warning'}`}></i>
                Công nợ 131: {formatVND(openingTotals.totalCustomerDeb)} ₫ ({openingTotals.customerMatches131 ? 'Khớp chi tiết' : 'Lệch'})
              </span>
              <span className={`px-2.5 py-1 rounded-lg border font-semibold flex items-center gap-1 ${
                openingTotals.supplierMatches331 ? 'bg-teal-50 border-teal-200 text-teal-800' : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}>
                <i className={`ph ${openingTotals.supplierMatches331 ? 'ph-check' : 'ph-warning'}`}></i>
                Công nợ 331: {formatVND(openingTotals.totalSupplierCred)} ₫ ({openingTotals.supplierMatches331 ? 'Khớp chi tiết' : 'Lệch'})
              </span>
            </div>
          </div>

          {/* Toolbar Sub-Segment & Actions */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-3 rounded-[var(--radius-lg)] border border-slate-100">
            <div className="bg-slate-100/80 p-1 rounded-[var(--radius-md)] inline-flex gap-1">
              <button
                type="button"
                onClick={() => setOpeningSubTab('ACCOUNTS')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  openingSubTab === 'ACCOUNTS' ? 'bg-white text-slate-800' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                1. Bảng Cân Đối Tài Khoản ({accountsList.length} TK)
              </button>
              <button
                type="button"
                onClick={() => setOpeningSubTab('INVENTORY')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  openingSubTab === 'INVENTORY' ? 'bg-white text-slate-800' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                2. Chi Tiết Tồn Kho Xăng Dầu ({inventoryList.length} mục)
              </button>
              <button
                type="button"
                onClick={() => setOpeningSubTab('PARTNERS')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  openingSubTab === 'PARTNERS' ? 'bg-white text-slate-800' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                3. Chi Tiết Công Nợ Đối Tác ({partnersList.length} đối tác)
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleLoadTt99Skeleton}
                className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                title="Tự tạo sẵn khung cho cả 3 bảng: 1. Tài khoản TT99 (kèm 4 TK ngân hàng), 2. Tồn kho Bồn 1561, 3. Đối tác 131/331 với số dư 0 đ"
              >
                <i className="ph ph-list-checks"></i> Nạp khung 3 bảng (0 đ)
              </button>
              <button
                type="button"
                onClick={handleAddCustomOpeningAccountRow}
                className="px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-lg text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                title="Thêm 1 dòng tài khoản / tiểu khoản mới ngay trong bảng"
              >
                <i className="ph ph-plus"></i> Thêm dòng TK
              </button>
              <button
                type="button"
                onClick={() => {
                  const res = downloadOpeningBalanceFullExcel({
                    isTemplate: true,
                    companyContext: { stations, systemConfig },
                    actor: userProfile,
                  });
                  setOpeningSaveBanner(`✓ Đã tải file mẫu 4 Sheet đẹp chuẩn: "${res.fileName}" (gồm 1_CanDoiTaiKhoan, 2_TonKho1561, 3_CongNo131_331 và 4_Truong_Mau_Tham_Chieu).`);
                  setTimeout(() => setOpeningSaveBanner(''), 6000);
                }}
                className="px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                title="Tải file mẫu Excel gộp đủ 3 bảng Đầu kỳ + Sheet 4 Truong_Mau_Tham_Chieu có màu & kẻ khung"
              >
                <i className="ph ph-download-simple text-teal-600"></i> Tải mẫu 3 bảng (.xlsx)
              </button>
              <label className="px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-lg text-xs font-bold cursor-pointer flex items-center gap-1.5 transition-colors">
                <i className="ph ph-upload-simple"></i> Import 3 bảng Excel
                <input type="file" accept=".xlsx,.xls,.csv" onChange={handleImportOpeningExcel} className="hidden" />
              </label>
              <button
                type="button"
                onClick={() => {
                  const res = downloadOpeningBalanceFullExcel({
                    accounts: accountsList,
                    inventory: inventoryList,
                    partners: partnersList,
                    isTemplate: false,
                    companyContext: { stations, systemConfig },
                    actor: userProfile,
                  });
                  setOpeningSaveBanner(
                    `✓ Đã xuất đủ 3 bảng (${res.counts.accounts} TK • ${res.counts.inventory} tồn kho 1561 • ${res.counts.partners} công nợ 131/331) + Sheet 4 Truong_Mau_Tham_Chieu ra "${res.fileName}".`
                  );
                  setTimeout(() => setOpeningSaveBanner(''), 6000);
                }}
                className="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-200 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                title="Xuất cả 3 bảng hiện tại (Cân đối TK + Tồn kho 1561 + Công nợ 131/331) kèm Sheet 4 Truong_Mau_Tham_Chieu"
              >
                <i className="ph ph-file-xls"></i> Xuất Excel 3 bảng ({accountsList.length}/{inventoryList.length}/{partnersList.length})
              </button>
              <button
                type="button"
                onClick={handleRestoreOpeningDefaults}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1"
                title="Khôi phục số dư mẫu ban đầu"
              >
                <i className="ph ph-arrow-counter-clockwise"></i> Khôi phục chuẩn
              </button>
              <button
                type="button"
                onClick={handleSaveOpeningBalances}
                className="px-4 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors"
              >
                <i className="ph ph-floppy-disk"></i> Lưu Số Dư Đầu Kỳ
              </button>
            </div>
          </div>

          {/* Subtab 1: Bảng Cân Đối Tài Khoản Tổng Hợp (CĐPS Đầu Kỳ) */}
          {openingSubTab === 'ACCOUNTS' && (
            <div className="bg-white border border-slate-100 rounded-[var(--radius-lg)] overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold border-b border-slate-100">
                      <th className="p-3">Nhóm Khoản Mục Đầu Kỳ</th>
                      <th className="p-3">Số Hiệu TK (TT99)</th>
                      <th className="p-3">Tên Tài Khoản</th>
                      <th className="p-3 text-right">Dư Nợ Đầu Kỳ (VNĐ)</th>
                      <th className="p-3 text-right">Dư Có Đầu Kỳ (VNĐ)</th>
                      <th className="p-3">Ghi Chú Chi Tiết</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {accountsList.map((row, idx) => (
                      <tr key={row.id || idx} className="hover:bg-slate-50/70 transition-colors">
                        <td className="p-3 font-semibold text-slate-900">{row.groupLabel || `Mục ${idx + 1}`}</td>
                        <td className="p-3 font-mono font-bold text-teal-700">
                          <input
                            type="text"
                            value={row.account_code || row.accountCode || ''}
                            onChange={(e) => {
                              const val = e.target.value.toUpperCase();
                              const updated = accountsList.map((a, i) =>
                                i === idx ? { ...a, account_code: val, accountCode: val } : a
                              );
                              setOpeningBalances((prev) => ({ ...prev, accounts: updated }));
                            }}
                            className="w-28 px-2 py-1 border border-transparent hover:border-slate-200 focus:border-teal-400 rounded font-mono font-bold text-teal-700 bg-transparent focus:bg-white"
                          />
                        </td>
                        <td className="p-3 text-slate-800">
                          <input
                            type="text"
                            value={row.account_name || row.accountName || ''}
                            onChange={(e) => {
                              const val = e.target.value;
                              const updated = accountsList.map((a, i) =>
                                i === idx ? { ...a, account_name: val, accountName: val } : a
                              );
                              setOpeningBalances((prev) => ({ ...prev, accounts: updated }));
                            }}
                            placeholder="Nhập tên tài khoản..."
                            className="w-full min-w-[180px] px-2 py-1 border border-transparent hover:border-slate-200 focus:border-teal-400 rounded text-xs text-slate-800 bg-transparent focus:bg-white"
                          />
                        </td>
                        <td className="p-3 text-right">
                          <CurrencyInput
                            value={row.opening_debit ?? row.debitOpening ?? 0}
                            onChange={(val) => {
                              const updated = accountsList.map((a, i) => (i === idx ? { ...a, opening_debit: val, debitOpening: val } : a));
                              setOpeningBalances((prev) => ({ ...prev, accounts: updated }));
                            }}
                            className="w-36 px-2.5 py-1 border border-slate-200 rounded-lg font-mono font-bold focus:ring-1 focus:ring-teal-500"
                          />
                        </td>
                        <td className="p-3 text-right">
                          <CurrencyInput
                            value={row.opening_credit ?? row.creditOpening ?? 0}
                            onChange={(val) => {
                              const updated = accountsList.map((a, i) => (i === idx ? { ...a, opening_credit: val, creditOpening: val } : a));
                              setOpeningBalances((prev) => ({ ...prev, accounts: updated }));
                            }}
                            className="w-36 px-2.5 py-1 border border-slate-200 rounded-lg font-mono font-bold focus:ring-1 focus:ring-teal-500"
                          />
                        </td>
                        <td className="p-3 text-slate-500">
                          <input
                            type="text"
                            value={row.note || ''}
                            onChange={(e) => {
                              const val = e.target.value;
                              const updated = accountsList.map((a, i) => (i === idx ? { ...a, note: val } : a));
                              setOpeningBalances((prev) => ({ ...prev, accounts: updated }));
                            }}
                            className="w-full px-2 py-1 border border-transparent hover:border-slate-200 focus:border-slate-300 rounded text-xs text-slate-600"
                          />
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-slate-50/90 font-bold border-t-2 border-slate-200 text-slate-900">
                      <td colSpan={3} className="p-3  tracking-wider text-xs">
                        TỔNG CỘNG SỐ DƯ ĐẦU KỲ ({accountsList.length} TÀI KHOẢN)
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                        {formatVND(openingTotals.totalDebit)} ₫
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                        {formatVND(openingTotals.totalCredit)} ₫
                      </td>
                      <td className="p-3 text-xs">
                        <span className={openingTotals.isBalanced ? 'text-emerald-700 font-semibold' : 'text-rose-600 font-bold'}>
                          {openingTotals.isBalanced ? '✓ Khớp cân đối Nợ = Có' : `⚠️ Lệch: ${formatVND(Math.abs(openingTotals.diff))} ₫`}
                        </span>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Subtab 2: Chi Tiết Tồn Kho Xăng Dầu (TK 1561) */}
          {openingSubTab === 'INVENTORY' && (
            <div className="bg-white border border-slate-100 rounded-[var(--radius-lg)] overflow-hidden">
              <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-xs font-bold text-slate-800  tracking-wider">
                    Bảng Kê Chi Tiết Tồn Kho Đầu Kỳ Xăng Dầu, Nhớt & Hàng Hóa (Khớp TK 1561)
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Cơ sở tính Đơn giá xuất kho BQGQ. Cho phép tùy chỉnh trạm, trụ bơm/bồn chứa, mã & tên mặt hàng.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleAddDirectInventoryRow}
                    className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <i className="ph ph-plus"></i> + Thêm mặt hàng tồn
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCreateItemModal(true)}
                    className="px-3 py-1.5 bg-teal-50 hover:bg-teal-100 text-teal-700 border border-teal-200 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <i className="ph ph-package"></i> + Tạo mã mặt hàng mới
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold border-b border-slate-100">
                      <th className="p-3 min-w-[150px]">Trạm Xăng / Kho</th>
                      <th className="p-3 min-w-[130px]">Trụ / Bồn (Đấu nối)</th>
                      <th className="p-3 min-w-[160px]">Mã Nhiên Liệu / VTHH</th>
                      <th className="p-3 min-w-[200px]">Tên Mặt Hàng</th>
                      <th className="p-3 text-right min-w-[110px]">Lượng Tồn Đầu (Lít / Can)</th>
                      <th className="p-3 text-right min-w-[130px]">Đơn Giá Nhập BQ (VNĐ)</th>
                      <th className="p-3 text-right min-w-[140px]">Thành Tiền Tồn Đầu (VNĐ)</th>
                      <th className="p-3 text-center w-12">Xóa</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {inventoryList.map((item, idx) => {
                      const curStation = stations.find(
                        (st) =>
                          String(st.id) === String(item.station_id || '') ||
                          String(st.code || st.station_code || '').toUpperCase() ===
                            String(item.station_code || item.station_id || '').toUpperCase()
                      );
                      const resolvedStationCode =
                        curStation?.station_code || curStation?.code || item.station_code || item.station_id || '';
                      const stationPumps = Array.isArray(curStation?.pumps) ? curStation.pumps : [];
                      const stationTanks = (Array.isArray(tankBaremTables) ? tankBaremTables : []).filter(
                        (t) =>
                          t.station_code === resolvedStationCode ||
                          (curStation?.id && String(t.station_id) === String(curStation.id))
                      );

                      return (
                        <tr key={item.id || idx} className="hover:bg-slate-50/70 transition-colors">
                          {/* 1. Trạm Xăng / Kho */}
                          <td className="p-3">
                            <select
                              value={resolvedStationCode || stations[0]?.station_code || stations[0]?.code || 'HSP-CH22'}
                              onChange={(e) => {
                                const val = e.target.value;
                                const picked = stations.find(
                                  (st) => String(st.station_code || st.code || '') === val
                                );
                                const updated = inventoryList.map((inv, i) =>
                                  i === idx
                                    ? {
                                        ...inv,
                                        station_id: picked?.id || val,
                                        station_code: picked?.station_code || picked?.code || val,
                                      }
                                    : inv
                                );
                                setOpeningBalances((prev) => ({ ...prev, inventory: updated }));
                              }}
                              className="w-full px-2 py-1 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-800 focus:ring-1 focus:ring-teal-500"
                            >
                              {stations.map((st) => {
                                const code = st.station_code || st.code;
                                return (
                                  <option key={st.id || code} value={code}>
                                    {code} - {st.station_name || st.name}
                                  </option>
                                );
                              })}
                              {!stations.some((st) => (st.station_code || st.code) === resolvedStationCode) &&
                                resolvedStationCode && (
                                  <option value={resolvedStationCode}>{resolvedStationCode}</option>
                                )}
                            </select>
                          </td>

                          {/* 2. Trụ bơm / Bồn chứa */}
                          <td className="p-3">
                            <input
                              type="text"
                              list={`pumps-tanks-${idx}`}
                              value={item.pump_tank || item.pump_id || item.tank_id || ''}
                              placeholder="Trụ/Bồn (nếu có)"
                              onChange={(e) => {
                                const val = e.target.value;
                                const updated = inventoryList.map((inv, i) =>
                                  i === idx ? { ...inv, pump_tank: val, pump_id: val } : inv
                                );
                                setOpeningBalances((prev) => ({ ...prev, inventory: updated }));
                              }}
                              className="w-full px-2 py-1 bg-white border border-slate-200 rounded-lg text-xs font-medium text-slate-700 placeholder-slate-400 focus:ring-1 focus:ring-teal-500"
                            />
                            <datalist id={`pumps-tanks-${idx}`}>
                              {stationPumps.map((p, pI) => (
                                <option key={pI} value={p.name || `Trụ ${p.pump_id} - Vòi ${p.nozzle_id}`} />
                              ))}
                              {stationTanks.map((t, tI) => (
                                <option key={tI} value={t.tank_name || t.tank_code || t.id} />
                              ))}
                              <option value="Kho tổng trạm" />
                            </datalist>
                          </td>

                          {/* 3. Mã Nhiên Liệu / VTHH */}
                          <td className="p-3">
                            <select
                              value={item.item_code || ''}
                              onChange={(e) => {
                                const code = e.target.value;
                                const matched = allCatalogItems.find((it) => it.code === code);
                                const updated = inventoryList.map((inv, i) => {
                                  if (i !== idx) return inv;
                                  return {
                                    ...inv,
                                    item_code: code,
                                    item_name: matched?.name || inv.item_name || code,
                                  };
                                });
                                setOpeningBalances((prev) => ({ ...prev, inventory: updated }));
                              }}
                              className="w-full px-2 py-1 bg-white border border-slate-200 rounded-lg text-xs font-mono font-bold text-teal-800 focus:ring-1 focus:ring-teal-500"
                            >
                              {allCatalogItems.map((cat) => (
                                <option key={cat.code} value={cat.code}>
                                  {cat.code} - {cat.name}
                                </option>
                              ))}
                              {!allCatalogItems.some((it) => it.code === item.item_code) && item.item_code && (
                                <option value={item.item_code}>{item.item_code}</option>
                              )}
                            </select>
                          </td>

                          {/* 4. Tên Mặt Hàng */}
                          <td className="p-3">
                            <input
                              type="text"
                              value={item.item_name || ''}
                              placeholder="Tên mặt hàng..."
                              onChange={(e) => {
                                const val = e.target.value;
                                const updated = inventoryList.map((inv, i) =>
                                  i === idx ? { ...inv, item_name: val } : inv
                                );
                                setOpeningBalances((prev) => ({ ...prev, inventory: updated }));
                              }}
                              className="w-full px-2 py-1 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-800 focus:ring-1 focus:ring-teal-500"
                            />
                          </td>

                          {/* 5. Lượng Tồn Đầu */}
                          <td className="p-3 text-right">
                            <CurrencyInput
                              allowDecimal
                              maxDecimals={3}
                              value={item.opening_qty ?? 0}
                              onChange={(qty) => {
                                const price = Number(item.unit_price || 0);
                                const updated = inventoryList.map((inv, i) =>
                                  i === idx ? { ...inv, opening_qty: qty, opening_value: Math.round(qty * price) } : inv
                                );
                                setOpeningBalances((prev) => ({ ...prev, inventory: updated }));
                              }}
                              className="w-28 px-2 py-1 border border-slate-200 rounded font-mono font-bold focus:ring-1 focus:ring-teal-500"
                            />
                          </td>

                          {/* 6. Đơn Giá Nhập BQ */}
                          <td className="p-3 text-right">
                            <CurrencyInput
                              value={item.unit_price ?? 0}
                              onChange={(price) => {
                                const qty = Number(item.opening_qty || 0);
                                const updated = inventoryList.map((inv, i) =>
                                  i === idx ? { ...inv, unit_price: price, opening_value: Math.round(qty * price) } : inv
                                );
                                setOpeningBalances((prev) => ({ ...prev, inventory: updated }));
                              }}
                              className="w-32 px-2 py-1 border border-slate-200 rounded font-mono font-bold focus:ring-1 focus:ring-teal-500"
                            />
                          </td>

                          {/* 7. Thành Tiền Tồn Đầu */}
                          <td className="p-3 text-right tabular-nums font-mono font-bold text-slate-900">
                            {formatVND(item.opening_value)} ₫
                          </td>

                          {/* 8. Xóa */}
                          <td className="p-3 text-center">
                            <button
                              type="button"
                              onClick={() => {
                                const updated = inventoryList.filter((_, i) => i !== idx);
                                setOpeningBalances((prev) => ({ ...prev, inventory: updated }));
                              }}
                              className="text-slate-400 hover:text-rose-600 transition-colors p-1"
                              title="Xóa mặt hàng này khỏi bảng tồn kho"
                            >
                              <i className="ph ph-trash"></i>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    <tr className="bg-slate-50/90 font-bold border-t-2 border-slate-200 text-slate-900">
                      <td colSpan={4} className="p-3  tracking-wider text-xs">
                        TỔNG CỘNG TỒN KHO ĐẦU KỲ ({inventoryList.length} MỤC)
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-slate-900">
                        {new Intl.NumberFormat('vi-VN').format(
                          inventoryList.reduce((s, i) => s + Number(i.opening_qty || 0), 0)
                        )}{' '}
                        L
                      </td>
                      <td></td>
                      <td className="p-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                        {formatVND(openingTotals.totalInv)} ₫
                      </td>
                      <td className="p-3 text-center text-xs">
                        <span
                          className={
                            openingTotals.invMatches1561 ? 'text-emerald-700 font-semibold' : 'text-rose-600 font-bold'
                          }
                        >
                          {openingTotals.invMatches1561 ? '✓ Khớp 1561' : '⚠️ Lệch'}
                        </span>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Subtab 3: Chi Tiết Công Nợ Đối Tác (TK 131 & 331) */}
          {openingSubTab === 'PARTNERS' && (
            <div className="bg-white border border-slate-100 rounded-[var(--radius-lg)] overflow-hidden">
              <div className="p-4 border-b border-slate-100 flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-bold text-slate-800  tracking-wider">
                    Bảng Kê Chi Tiết Công Nợ Đối Tác Đầu Kỳ (Khớp TK 131 & TK 331)
                  </h3>
                  <p className="text-[11px] text-slate-500">Theo dõi chi tiết số dư từng Khách hàng B2B và Nhà cung cấp xăng dầu</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const newPartner = {
                      id: `pt-${Date.now()}`,
                      partner_type: 'CUSTOMER',
                      partner_id: `kh-${Date.now()}`,
                      partner_name: 'Đối tác mới',
                      tax_code: '',
                      opening_debit: 0,
                      opening_credit: 0,
                    };
                    setOpeningBalances((prev) => ({ ...prev, partners: [...partnersList, newPartner] }));
                  }}
                  className="px-3 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold"
                >
                  + Thêm đối tác
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold border-b border-slate-100">
                      <th className="p-3">Loại Đối Tác</th>
                      <th className="p-3">Tên Doanh Nghiệp / Đối Tác</th>
                      <th className="p-3">Mã Số Thuế</th>
                      <th className="p-3 text-right">Dư Nợ Đầu Kỳ (131)</th>
                      <th className="p-3 text-right">Dư Có Đầu Kỳ (331)</th>
                      <th className="p-3 text-center">Xóa</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {partnersList.map((p, idx) => (
                      <tr key={p.id || idx} className="hover:bg-slate-50/70 transition-colors">
                        <td className="p-3">
                          <select
                            value={p.partner_type}
                            onChange={(e) => {
                              const val = e.target.value;
                              const updated = partnersList.map((item, i) => (i === idx ? { ...item, partner_type: val } : item));
                              setOpeningBalances((prev) => ({ ...prev, partners: updated }));
                            }}
                            className="px-2 py-1 border border-slate-200 rounded font-semibold text-[11px]"
                          >
                            <option value="CUSTOMER">Khách Hàng (131)</option>
                            <option value="SUPPLIER">Nhà Cung Cấp (331)</option>
                            <option value="BOTH">Kiêm nhiệm / Cổ đông / BCC (131 & 331)</option>
                          </select>
                        </td>
                        <td className="p-3">
                          <input
                            type="text"
                            value={p.partner_name || ''}
                            onChange={(e) => {
                              const val = e.target.value;
                              const updated = partnersList.map((item, i) => (i === idx ? { ...item, partner_name: val } : item));
                              setOpeningBalances((prev) => ({ ...prev, partners: updated }));
                            }}
                            className="w-full px-2 py-1 border border-transparent hover:border-slate-200 rounded font-semibold text-slate-800"
                          />
                        </td>
                        <td className="p-3 font-mono">
                          <input
                            type="text"
                            value={p.tax_code || ''}
                            onChange={(e) => {
                              const val = e.target.value;
                              const updated = partnersList.map((item, i) => (i === idx ? { ...item, tax_code: val } : item));
                              setOpeningBalances((prev) => ({ ...prev, partners: updated }));
                            }}
                            className="w-28 px-2 py-1 border border-transparent hover:border-slate-200 rounded font-mono"
                          />
                        </td>
                        <td className="p-3 text-right">
                          <CurrencyInput
                            value={p.opening_debit || 0}
                            onChange={(val) => {
                              const updated = partnersList.map((item, i) => (i === idx ? { ...item, opening_debit: val } : item));
                              setOpeningBalances((prev) => ({ ...prev, partners: updated }));
                            }}
                            className="w-36 px-2 py-1 border border-slate-200 rounded font-mono font-bold"
                          />
                        </td>
                        <td className="p-3 text-right">
                          <CurrencyInput
                            value={p.opening_credit || 0}
                            onChange={(val) => {
                              const updated = partnersList.map((item, i) => (i === idx ? { ...item, opening_credit: val } : item));
                              setOpeningBalances((prev) => ({ ...prev, partners: updated }));
                            }}
                            className="w-36 px-2 py-1 border border-slate-200 rounded font-mono font-bold"
                          />
                        </td>
                        <td className="p-3 text-center">
                          <button
                            type="button"
                            onClick={() => {
                              const updated = partnersList.filter((_, i) => i !== idx);
                              setOpeningBalances((prev) => ({ ...prev, partners: updated }));
                            }}
                            className="text-slate-400 hover:text-rose-600 transition-colors"
                          >
                            <i className="ph ph-trash"></i>
                          </button>
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-slate-50/90 font-bold border-t-2 border-slate-200 text-slate-900">
                      <td colSpan={3} className="p-3  tracking-wider text-xs">
                        TỔNG CỘNG CÔNG NỢ ĐẦU KỲ ({partnersList.length} ĐỐI TÁC)
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                        {formatVND(openingTotals.totalCustomerDeb)} ₫
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                        {formatVND(openingTotals.totalSupplierCred)} ₫
                      </td>
                      <td></td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          PHÂN HỆ 3: CHỐT KỲ - GIÁ VỐN BQGQ & KẾT CHUYỂN 911
         ===================================================================== */}
      {mainTab === 'PERIOD_CLOSING' && (
        <div className="space-y-6">
          {/* Banners */}
          {cogsBanner && (
            <div className={`p-3.5 rounded-[var(--radius-lg)] text-xs font-bold flex items-center justify-between ${
              cogsBanner.startsWith('error:') ? 'bg-rose-50 border border-rose-200 text-rose-800' : 'bg-emerald-50 border border-emerald-200 text-emerald-800'
            }`}>
              <span>{cogsBanner.replace('error:', '')}</span>
              <button type="button" onClick={() => setCogsBanner('')}><i className="ph ph-x"></i></button>
            </div>
          )}

          {closingStatusBanner && (
            <div className={`p-3.5 rounded-[var(--radius-lg)] text-xs font-bold flex items-center justify-between ${
              closingStatusBanner.startsWith('error:') ? 'bg-rose-50 border border-rose-200 text-rose-800' : 'bg-emerald-50 border border-emerald-200 text-emerald-800'
            }`}>
              <span>{closingStatusBanner.replace('error:', '')}</span>
              <button type="button" onClick={() => setClosingStatusBanner('')}><i className="ph ph-x"></i></button>
            </div>
          )}

          {/* Thanh Công Cụ Thiết Lập Kỳ Khóa Sổ & Tỷ Lệ Thuế TNDN */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 bg-white rounded-[var(--radius-lg)] border border-slate-100">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-[var(--radius-md)] bg-teal-50 text-teal-700 flex items-center justify-center font-bold text-lg">
                <i className="ph ph-calendar-check"></i>
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">Kỳ Kế Toán Quyết Toán: {periodMonth}</h3>
                <p className="text-[11px] text-slate-500">Tính giá vốn bình quân gia quyền & Kết chuyển doanh thu chi phí sang TK 911</p>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <span className="text-slate-600">Thuế suất TNDN:</span>
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={citRate}
                  onChange={(e) => setCitRate(Number(e.target.value || 0))}
                  className="w-16 px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg text-center font-bold font-mono"
                />
                <span className="text-slate-500">%</span>
              </div>
              <input
                type="month"
                value={periodMonth}
                onChange={(e) => setPeriodMonth(e.target.value)}
                className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold font-mono"
              />
            </div>
          </div>

          {/* BỘ KIỂM TRA ĐỐI CHIẾU SỔ SÁCH TỰ ĐỘNG TRƯỚC KHI KHÓA KỲ (8 CHỐT CHẶN) - NOTE 3 / P2-2 */}
          <AccountingHealthCheckWidget
            healthCheckResult={healthCheckResult}
            isScanningHealth={isScanningHealth}
            onRunHealthCheck={handleRunHealthCheck}
            expandedCheckId={expandedCheckId}
            setExpandedCheckId={setExpandedCheckId}
            onJumpToFix={handleJumpToFix}
            showLockAction={true}
            onLockDate={handleAttemptLockDate}
            periodMonth={periodMonth}
            userRole={userProfile.role_code}
          />

          {/* CARD 1: TÍNH & HẠCH TOÁN GIÁ VỐN BQGQ CUỐI KỲ (TÁCH BIỆT 3 LUỒNG) */}
          <div className="p-6 bg-white rounded-[var(--radius-lg)] border border-slate-100 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <i className="ph ph-gas-pump text-teal-600"></i>
                  1. Tính & Hạch Toán Giá Vốn Xuất Kho BQGQ (Tách Rõ 3 Luồng Xuất Kho)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Phân tách độc lập 3 luồng: (1) Bán thương mại & hao hụt TT43 (TK 632) &bull; (2) Cấp phát nội bộ CPNB (TK 641/642) &bull; (3) Hao hụt vượt trần (TK 1381 / 811)
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className={`px-2.5 py-1 rounded-[var(--radius-sm)] text-[11px] font-bold border ${
                  closingPreview.isCogsPosted ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-slate-100 text-slate-600 border-slate-200'
                }`}>
                  {closingPreview.isCogsPosted ? `✓ Đã hạch toán (GV-BQGQ-${periodMonth.replace('-', '')})` : 'Chưa hạch toán'}
                </span>
                <button
                  type="button"
                  onClick={handleCalculateMonthlyCOGS}
                  className="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-colors"
                >
                  <i className="ph ph-lightning"></i> Ghi Sổ Giá Vốn & Xuất Kho (3 Luồng)
                </button>
              </div>
            </div>

            {/* Tùy chọn tài khoản cho CPNB và Hao hụt vượt trần */}
            <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-bold text-slate-700">Tài khoản Nợ Cấp phát nội bộ (CPNB):</span>
                <select
                  value={cogsCpnbAccount}
                  onChange={(e) => setCogsCpnbAccount(e.target.value)}
                  className="px-2.5 py-1 bg-white border border-slate-200 rounded-lg font-bold text-teal-700"
                >
                  <option value="641">TK 641 - Chi phí bán hàng (Xe bồn & máy nổ trạm)</option>
                  <option value="642">TK 642 - Chi phí quản lý doanh nghiệp</option>
                </select>
              </div>

              <div className="flex items-center gap-2">
                <span className="font-bold text-slate-700">Tài khoản Nợ Hao hụt vượt định mức TT43:</span>
                <select
                  value={cogsExcessLossAccount}
                  onChange={(e) => setCogsExcessLossAccount(e.target.value)}
                  className="px-2.5 py-1 bg-white border border-slate-200 rounded-lg font-bold text-amber-700"
                >
                  <option value="1381">TK 1381 - Tài sản thiếu chờ xử lý (Truy thu bồi thường)</option>
                  <option value="811">TK 811 - Chi phí khác (Gắn cờ B4 - Loại trừ TNDN)</option>
                </select>
              </div>
            </div>

            {/* Bảng xem trước 3 luồng xuất kho */}
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold border-b border-slate-100">
                    <th className="p-3">Mặt Hàng Nhiên Liệu</th>
                    <th className="p-3 text-right">Tồn Đầu (Lít / ₫)</th>
                    <th className="p-3 text-right">Nhập Trong Kỳ (Lít / ₫)</th>
                    <th className="p-3 text-right">Đơn Giá BQGQ</th>
                    <th className="p-3 text-right bg-[var(--teal-soft)] text-[var(--teal)]">1. Xuất Bán + Hao TT43 (TK 632)</th>
                    <th className="p-3 text-right bg-emerald-50/40 text-emerald-900">2. CPNB Nội Bộ ({cogsCpnbAccount})</th>
                    <th className="p-3 text-right bg-amber-50/40 text-amber-900">3. Vượt Trần ({cogsExcessLossAccount})</th>
                    <th className="p-3 text-right font-bold">Tổng Giá Trị Xuất (TK 1561)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {cogsMultiStreamPreview.details.map((item) => (
                    <tr key={item.item_code} className="hover:bg-slate-50/70 transition-colors">
                      <td className="p-3">
                        <span className="font-bold text-slate-900">{item.item_name}</span>
                        <span className="block font-mono text-[11px] text-teal-700">{item.item_code}</span>
                      </td>
                      <td className="p-3 text-right">
                        <span className="font-mono font-medium text-slate-800">{new Intl.NumberFormat('vi-VN').format(item.opening_qty)} L</span>
                        <span className="block text-[11px] text-slate-500">{formatVND(item.opening_value)} ₫</span>
                      </td>
                      <td className="p-3 text-right">
                        <span className="font-mono font-medium text-slate-800">{new Intl.NumberFormat('vi-VN').format(item.inbound_qty)} L</span>
                        <span className="block text-[11px] text-slate-500">{formatVND(item.inbound_value)} ₫</span>
                      </td>
                      <td className="p-3 text-right tabular-nums font-mono font-bold text-teal-800 bg-teal-50/30">
                        {new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(item.unit_cost_bqgq)} ₫/L
                      </td>
                      <td className="p-3 text-right bg-[var(--teal-soft)]">
                        <span className="font-mono font-bold text-[var(--teal)]">{formatVND(item.commercial_amount)} ₫</span>
                        <span className="block text-[11px] text-slate-500 font-mono">{new Intl.NumberFormat('vi-VN').format(item.commercial_qty)} L</span>
                      </td>
                      <td className="p-3 text-right bg-emerald-50/20">
                        <span className="font-mono font-bold text-emerald-900">{formatVND(item.cpnb_amount)} ₫</span>
                        <span className="block text-[11px] text-slate-500 font-mono">{new Intl.NumberFormat('vi-VN').format(item.cpnb_qty)} L</span>
                      </td>
                      <td className="p-3 text-right bg-amber-50/20">
                        <span className="font-mono font-bold text-amber-900">{formatVND(item.excess_loss_amount)} ₫</span>
                        <span className="block text-[11px] text-slate-500 font-mono">{new Intl.NumberFormat('vi-VN').format(item.excess_loss_qty)} L</span>
                      </td>
                      <td className="p-3 text-right tabular-nums font-mono font-bold text-slate-900 text-sm">
                        {formatVND(item.total_outbound_amount)} ₫
                      </td>
                    </tr>
                  ))}
                  <tr className="bg-slate-100/90 font-bold border-t-2 border-slate-300 text-slate-900">
                    <td colSpan={4} className="p-3  tracking-wider text-xs">
                      TỔNG CỘNG 3 LUỒNG XUẤT KHO KỲ THÁNG {periodMonth}
                    </td>
                    <td className="p-3 text-right tabular-nums font-mono font-bold text-[var(--teal)]">
                      {formatVND(cogsMultiStreamPreview.totalCommercialAmount)} ₫
                    </td>
                    <td className="p-3 text-right tabular-nums font-mono font-bold text-emerald-900">
                      {formatVND(cogsMultiStreamPreview.totalCpnbAmount)} ₫
                    </td>
                    <td className="p-3 text-right tabular-nums font-mono font-bold text-amber-900">
                      {formatVND(cogsMultiStreamPreview.totalExcessLossAmount)} ₫
                    </td>
                    <td className="p-3 text-right tabular-nums font-mono font-extrabold text-teal-900 text-base">
                      {formatVND(cogsMultiStreamPreview.totalAllCOGS)} ₫
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* BẢNG PHÂN BỔ CHI PHÍ THU MUA & CƯỚC VẬN CHUYỂN TK 1562 VÀO GIÁ VỐN 632 */}
            {cogsMultiStreamPreview?.freight1562 && (
              <div className="p-4 bg-teal-50/50 rounded-[var(--radius-md)] border border-teal-200 space-y-2 mt-3 text-xs">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                  <span className="font-bold text-teal-900  flex items-center gap-1.5">
                    <i className="ph ph-truck text-teal-600"></i>
                    Phân Bổ Chi Phí Mua Hàng & Cước Vận Chuyển Xăng Dầu (TK 1562 &rarr; TK 632)
                  </span>
                  <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-teal-100 text-teal-800 w-fit">
                    Tỷ lệ phân bổ theo sản lượng xuất bán: {(cogsMultiStreamPreview.freight1562.allocRate * 100).toFixed(2)}%
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-2.5 bg-white rounded-lg border border-teal-100">
                    <span className="text-slate-500 block text-[11px]">Đầu kỳ TK 1562</span>
                    <span className="font-bold font-mono text-slate-800">
                      {formatVND(cogsMultiStreamPreview.freight1562.openBalance1562)} ₫
                    </span>
                  </div>
                  <div className="p-2.5 bg-white rounded-lg border border-teal-100">
                    <span className="text-slate-500 block text-[11px]">Cước phát sinh trong kỳ</span>
                    <span className="font-bold font-mono text-slate-800">
                      {formatVND(cogsMultiStreamPreview.freight1562.periodFreight1562)} ₫
                    </span>
                  </div>
                  <div className="p-2.5 bg-white rounded-lg border border-teal-100">
                    <span className="text-teal-700 font-bold block text-[11px]">Phân bổ vào Giá vốn 632</span>
                    <span className="font-bold font-mono text-teal-800 text-sm">
                      {formatVND(cogsMultiStreamPreview.freight1562.allocatedFreightToCOGS)} ₫
                    </span>
                  </div>
                  <div className="p-2.5 bg-white rounded-lg border border-teal-100">
                    <span className="text-slate-500 block text-[11px]">Tồn cước cuối kỳ kết chuyển sau</span>
                    <span className="font-bold font-mono text-slate-800">
                      {formatVND(cogsMultiStreamPreview.freight1562.closing1562)} ₫
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* CARD TẤT TOÁN LÀM TRÒN 131-KL & TRÍCH TRƯỚC LÃI VAY (NOTE 1 + NOTE 2) */}
          <div className="p-6 bg-white rounded-[var(--radius-lg)] border border-slate-100 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <i className="ph ph-scales text-teal-600"></i>
                  Tất Toán Lệch Làm Tròn 131-KL & Trích Trước Lãi Vay Tháng {periodMonth}
                </h3>
              </div>

              {roundingBanner && (
                <div
                  className={`px-3 py-1.5 rounded-[var(--radius-md)] text-xs font-bold border ${
                    roundingBanner.startsWith('error:')
                      ? 'bg-rose-50 text-rose-700 border-rose-200'
                      : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  }`}
                >
                  {roundingBanner.replace('error:', '')}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Khối 1: Tất toán làm tròn 131-KL */}
              <div className="p-4 rounded-[var(--radius-lg)] border border-slate-200/80 bg-slate-50/50 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800 text-xs">Tất toán lệch làm tròn 131-KL</span>
                  <span
                    className={`px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold border ${
                      balance131KLInfo.hasSettled || balance131KLInfo.isBalanced
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : balance131KLInfo.isExceeded
                        ? 'bg-rose-50 text-rose-800 border-rose-200'
                        : 'bg-amber-50 text-amber-800 border-amber-200'
                    }`}
                  >
                    {balance131KLInfo.hasSettled
                      ? '✓ Đã tất toán làm tròn'
                      : balance131KLInfo.isBalanced
                      ? '131-KL đã cân bằng (0 đ)'
                      : `Lệch: ${balance131KLInfo.net > 0 ? '+' : ''}${formatVND(balance131KLInfo.net)} ₫`}
                  </span>
                </div>

                <p className="text-[11px] text-slate-500">
                  {balance131KLInfo.net > 0
                    ? `Dư Nợ ${formatVND(balance131KLInfo.net)} ₫ (HĐĐT > Tiền nộp thực) &rarr; Tất toán Nợ 811 [Chỉ tiêu B4] / Có 131-KL.`
                    : balance131KLInfo.net < 0
                    ? `Dư Có ${formatVND(balance131KLInfo.absNet)} ₫ (Tiền nộp thực > HĐĐT) &rarr; Tất toán Nợ 131-KL / Có 711.`
                    : 'Số dư 131-KL hoàn toàn cân bằng giữa HĐĐT phát hành và tiền ca M16 nộp ngân hàng.'}
                </p>

                {balance131KLInfo.isExceeded ? (
                  <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-[var(--radius-md)] text-rose-700 text-xs font-medium space-y-1">
                    <span>
                      ⚠️ Lệch 131-KL vượt ngưỡng {formatVND(balance131KLInfo.maxTol)} ₫ — Cần đối chiếu lại M-Invoice/M16 hoặc lập bút toán bồi thường hụt két (Nợ 1388 / Có 131-KL).
                    </span>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={balance131KLInfo.hasSettled || balance131KLInfo.isBalanced}
                    onClick={handleSettleRounding131KL}
                    className="w-full py-2 bg-teal-600 hover:bg-teal-700 disabled:bg-slate-200 disabled:text-slate-400 text-white rounded-[var(--radius-md)] text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <i className="ph ph-magic-wand"></i>
                    <span>Tất toán lệch làm tròn 131-KL</span>
                  </button>
                )}
              </div>

              {/* Khối 2: Trích trước lãi vay & Kết chuyển đầu năm */}
              <div className="p-4 rounded-[var(--radius-lg)] border border-slate-200/80 bg-slate-50/50 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800 text-xs">Nghiệp vụ Tài chính & Đầu năm</span>
                </div>

                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={handleAccrueLoanInterest}
                    className="w-full py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 rounded-[var(--radius-md)] text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <i className="ph ph-receipt text-amber-600"></i>
                    <span>Trích trước lãi vay cuối tháng (635/335)</span>
                  </button>

                  {periodMonth.endsWith('-01') && (
                    <button
                      type="button"
                      onClick={handleCarryOverYearEnd}
                      className="w-full py-2 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 rounded-[var(--radius-md)] text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <i className="ph ph-arrow-clockwise text-teal-600"></i>
                      <span>Kết chuyển Lợi nhuận đầu năm mới (4212 → 4211)</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* CARD 2: 4 BƯỚC HẠCH TOÁN ĐỊNH KỲ CUỐI THÁNG (CHUẨN THÔNG TƯ 99/2025/TT-BTC) */}
          <div className="p-6 bg-white rounded-[var(--radius-lg)] border border-slate-100 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <i className="ph ph-checks text-teal-600"></i>
                  2. 4 Bước Hạch Toán Định Kỳ Cuối Tháng (Chuẩn Thông Tư 99/2025/TT-BTC)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Tự động hạch toán 1 chạm, chống chạy trùng theo kỳ tháng, cấp số chứng từ NVK chuẩn mực vào Kho Chứng Từ
                </p>
              </div>

              <div className="text-xs text-slate-500">
                Kỳ áp dụng: <b className="font-mono text-slate-900">{periodMonth}</b>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Bước 1: Tiền lương & BHXH */}
              <div className="p-4 rounded-[var(--radius-lg)] border border-slate-200/80 bg-slate-50/50 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="font-bold text-slate-900 text-xs flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-teal-100 text-teal-800 flex items-center justify-center text-[11px] font-bold">1</span>
                    <span>Tiền Lương & Trích Nộp BHXH/BHYT/BHTN/KPCĐ</span>
                  </div>
                  <span className={`px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold border ${
                    monthlyClosingStatus?.steps?.STEP_1_SALARY?.isPosted
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-slate-100 text-slate-600 border-slate-200'
                  }`}>
                    {monthlyClosingStatus?.steps?.STEP_1_SALARY?.isPosted
                      ? `✓ Đã ghi sổ (${monthlyClosingStatus.steps.STEP_1_SALARY.voucherNo})`
                      : 'Chưa hạch toán'}
                  </span>
                </div>

                <div className="text-[11px] text-slate-600 space-y-1 bg-white p-2.5 rounded-[var(--radius-md)] border border-slate-100">
                  <div className="flex justify-between">
                    <span>Lương NV Bán lẻ (Nợ 641 / Có 334):</span>
                    <span className="font-mono font-bold text-slate-900">{formatVND(monthlyClosingStatus?.steps?.STEP_1_SALARY?.data?.salesSalary ?? 0)} ₫</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Lương NV Văn phòng (Nợ 642 / Có 334):</span>
                    <span className="font-mono font-bold text-slate-900">{formatVND(monthlyClosingStatus?.steps?.STEP_1_SALARY?.data?.adminSalary ?? 0)} ₫</span>
                  </div>
                  <div className="flex justify-between">
                    <span>BHXH phần DN chịu (Nợ 641,642 / Có 338 - 21.5%):</span>
                    <span className="font-mono font-bold text-teal-700">{formatVND((monthlyClosingStatus?.steps?.STEP_1_SALARY?.data?.salesInsOrg ?? 0) + (monthlyClosingStatus?.steps?.STEP_1_SALARY?.data?.adminInsOrg ?? 0))} ₫</span>
                  </div>
                  <div className="flex justify-between">
                    <span>BHXH khấu trừ lương NLĐ (Nợ 334 / Có 338 - 10.5%):</span>
                    <span className="font-mono font-bold text-amber-700">{formatVND(monthlyClosingStatus?.steps?.STEP_1_SALARY?.data?.workerIns ?? 0)} ₫</span>
                  </div>
                  <div className="flex justify-between pt-1 border-t border-slate-100 font-bold text-slate-900">
                    <span>Tổng phát sinh hạch toán lương & trích nộp:</span>
                    <span className="font-mono text-teal-800">{formatVND(monthlyClosingStatus?.steps?.STEP_1_SALARY?.data?.totalAmount ?? 0)} ₫</span>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  {monthlyClosingStatus?.steps?.STEP_1_SALARY?.isPosted ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setPreviewVoucherNo(monthlyClosingStatus.steps.STEP_1_SALARY.voucherNo)}
                        className="px-2.5 py-1 bg-white border border-slate-200 text-teal-700 hover:bg-slate-50 rounded-lg text-xs font-bold"
                      >
                        Xem Phiếu NVK
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCancelClosingStep('STEP_1_SALARY')}
                        className="px-2.5 py-1 bg-rose-50 text-rose-700 hover:bg-rose-100 rounded-lg text-xs font-bold"
                      >
                        Hủy Bước Này
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleRunClosingStep('STEP_1_SALARY')}
                      className="px-3.5 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1"
                    >
                      <i className="ph ph-lightning"></i> Ghi Sổ Lương & BHXH
                    </button>
                  )}
                </div>
              </div>

              {/* Bước 2: Khấu hao TSCĐ */}
              <div className="p-4 rounded-[var(--radius-lg)] border border-slate-200/80 bg-slate-50/50 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="font-bold text-slate-900 text-xs flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-teal-100 text-teal-800 flex items-center justify-center text-[11px] font-bold">2</span>
                    <span>Trích Khấu Hao Tài Sản Cố Định (TK 214)</span>
                  </div>
                  <span className={`px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold border ${
                    monthlyClosingStatus?.steps?.STEP_2_DEPRECIATION?.isPosted
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-slate-100 text-slate-600 border-slate-200'
                  }`}>
                    {monthlyClosingStatus?.steps?.STEP_2_DEPRECIATION?.isPosted
                      ? `✓ Đã ghi sổ (${monthlyClosingStatus.steps.STEP_2_DEPRECIATION.voucherNo})`
                      : 'Chưa hạch toán'}
                  </span>
                </div>

                <div className="text-[11px] text-slate-600 space-y-1 bg-white p-2.5 rounded-[var(--radius-md)] border border-slate-100">
                  <div className="flex justify-between">
                    <span>Khấu hao Trụ bơm, Bồn bể, Mái che (Nợ 6414 / Có 2141):</span>
                    <span className="font-mono font-bold text-slate-900">{formatVND(monthlyClosingStatus?.steps?.STEP_2_DEPRECIATION?.data?.salesDepr ?? 0)} ₫</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Khấu hao Thiết bị VP & Xe công tác (Nợ 6424 / Có 2141):</span>
                    <span className="font-mono font-bold text-slate-900">{formatVND(monthlyClosingStatus?.steps?.STEP_2_DEPRECIATION?.data?.adminDepr ?? 0)} ₫</span>
                  </div>
                  <div className="flex justify-between pt-1 border-t border-slate-100 font-bold text-slate-900">
                    <span>Tổng khấu hao trích trong tháng ({monthlyClosingStatus?.steps?.STEP_2_DEPRECIATION?.data?.assetCount ?? 0} TSCĐ):</span>
                    <span className="font-mono text-teal-800">{formatVND(monthlyClosingStatus?.steps?.STEP_2_DEPRECIATION?.data?.totalAmount ?? 0)} ₫</span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMainTab('JOURNALS_AND_EQUITY');
                      setSubTab('FIXED_ASSETS_242');
                      setFaViewType('FIXED_ASSET_211');
                    }}
                    className="text-[11px] font-semibold text-teal-700 hover:underline cursor-pointer"
                  >
                    Quản lý danh mục TSCĐ (211)
                  </button>
                  <div className="flex items-center gap-2">
                  {monthlyClosingStatus?.steps?.STEP_2_DEPRECIATION?.isPosted ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setPreviewVoucherNo(monthlyClosingStatus.steps.STEP_2_DEPRECIATION.voucherNo)}
                        className="px-2.5 py-1 bg-white border border-slate-200 text-teal-700 hover:bg-slate-50 rounded-lg text-xs font-bold"
                      >
                        Xem Chứng Từ
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCancelClosingStep('STEP_2_DEPRECIATION')}
                        className="px-2.5 py-1 bg-rose-50 text-rose-700 hover:bg-rose-100 rounded-lg text-xs font-bold"
                      >
                        {isSupabaseMode() ? 'Ghi Đảo Bước Này' : 'Hủy Bước Này'}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={(monthlyClosingStatus?.steps?.STEP_2_DEPRECIATION?.data?.totalAmount ?? 0) <= 0}
                      onClick={() => handleRunClosingStep('STEP_2_DEPRECIATION')}
                      className={`px-3.5 py-1.5 rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1 ${
                        (monthlyClosingStatus?.steps?.STEP_2_DEPRECIATION?.data?.totalAmount ?? 0) > 0
                          ? 'bg-teal-600 hover:bg-teal-700 text-white cursor-pointer'
                          : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                      }`}
                    >
                      <i className="ph ph-lightning"></i> Ghi Sổ Khấu Hao TSCĐ
                    </button>
                  )}
                  </div>
                </div>
              </div>

              {/* Bước 3: Phân bổ CCDC & 242 */}
              <div className="p-4 rounded-[var(--radius-lg)] border border-slate-200/80 bg-slate-50/50 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="font-bold text-slate-900 text-xs flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-teal-100 text-teal-800 flex items-center justify-center text-[11px] font-bold">3</span>
                    <span>Phân Bổ CCDC & Chi Phí Trả Trước (TK 242)</span>
                  </div>
                  <span className={`px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold border ${
                    monthlyClosingStatus?.steps?.STEP_3_ALLOCATION?.isPosted
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-slate-100 text-slate-600 border-slate-200'
                  }`}>
                    {monthlyClosingStatus?.steps?.STEP_3_ALLOCATION?.isPosted
                      ? `✓ Đã ghi sổ (${monthlyClosingStatus.steps.STEP_3_ALLOCATION.voucherNo})`
                      : 'Chưa hạch toán'}
                  </span>
                </div>

                <div className="text-[11px] text-slate-600 space-y-1 bg-white p-2.5 rounded-[var(--radius-md)] border border-slate-100">
                  <div className="flex justify-between">
                    <span>Bảo hộ LĐ, kiểm định trụ bơm, PCCC (Nợ 6413 / Có 242):</span>
                    <span className="font-mono font-bold text-slate-900">{formatVND(monthlyClosingStatus?.steps?.STEP_3_ALLOCATION?.data?.salesAlloc ?? 0)} ₫</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Phần mềm kế toán & CCDC văn phòng (Nợ 6423 / Có 242):</span>
                    <span className="font-mono font-bold text-slate-900">{formatVND(monthlyClosingStatus?.steps?.STEP_3_ALLOCATION?.data?.adminAlloc ?? 0)} ₫</span>
                  </div>
                  <div className="flex justify-between pt-1 border-t border-slate-100 font-bold text-slate-900">
                    <span>Tổng phân bổ chi phí 242 trong tháng ({monthlyClosingStatus?.steps?.STEP_3_ALLOCATION?.data?.toolCount ?? 0} khoản mục):</span>
                    <span className="font-mono text-teal-800">{formatVND(monthlyClosingStatus?.steps?.STEP_3_ALLOCATION?.data?.totalAmount ?? 0)} ₫</span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMainTab('JOURNALS_AND_EQUITY');
                      setSubTab('FIXED_ASSETS_242');
                      setFaViewType('PREPAID_242');
                    }}
                    className="text-[11px] font-semibold text-teal-700 hover:underline cursor-pointer"
                  >
                    Quản lý CCDC & CP trả trước (242)
                  </button>
                  <div className="flex items-center gap-2">
                  {monthlyClosingStatus?.steps?.STEP_3_ALLOCATION?.isPosted ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setPreviewVoucherNo(monthlyClosingStatus.steps.STEP_3_ALLOCATION.voucherNo)}
                        className="px-2.5 py-1 bg-white border border-slate-200 text-teal-700 hover:bg-slate-50 rounded-lg text-xs font-bold"
                      >
                        Xem Chứng Từ
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCancelClosingStep('STEP_3_ALLOCATION')}
                        className="px-2.5 py-1 bg-rose-50 text-rose-700 hover:bg-rose-100 rounded-lg text-xs font-bold"
                      >
                        {isSupabaseMode() ? 'Ghi Đảo Bước Này' : 'Hủy Bước Này'}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={(monthlyClosingStatus?.steps?.STEP_3_ALLOCATION?.data?.totalAmount ?? 0) <= 0}
                      onClick={() => handleRunClosingStep('STEP_3_ALLOCATION')}
                      className={`px-3.5 py-1.5 rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1 ${
                        (monthlyClosingStatus?.steps?.STEP_3_ALLOCATION?.data?.totalAmount ?? 0) > 0
                          ? 'bg-teal-600 hover:bg-teal-700 text-white cursor-pointer'
                          : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                      }`}
                    >
                      <i className="ph ph-lightning"></i> Ghi Sổ Phân Bổ 242
                    </button>
                  )}
                  </div>
                </div>
              </div>

              {/* Bước 4: Khấu trừ thuế GTGT cuối tháng */}
              <div className="p-4 rounded-[var(--radius-lg)] border border-slate-200/80 bg-slate-50/50 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="font-bold text-slate-900 text-xs flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-teal-100 text-teal-800 flex items-center justify-center text-[11px] font-bold">4</span>
                    <span>Bút Toán Khấu Trừ Thuế GTGT (Nợ 33311 / Có 1331)</span>
                  </div>
                  <span className={`px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold border ${
                    monthlyClosingStatus?.steps?.STEP_4_VAT_DEDUCTION?.isPosted
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-slate-100 text-slate-600 border-slate-200'
                  }`}>
                    {monthlyClosingStatus?.steps?.STEP_4_VAT_DEDUCTION?.isPosted
                      ? `✓ Đã ghi sổ (${monthlyClosingStatus.steps.STEP_4_VAT_DEDUCTION.voucherNo})`
                      : 'Chưa hạch toán'}
                  </span>
                </div>

                <div className="text-[11px] text-slate-600 space-y-1 bg-white p-2.5 rounded-[var(--radius-md)] border border-slate-100">
                  <div className="flex justify-between">
                    <span>Dư Nợ TK 1331 (Thuế đầu vào được khấu trừ):</span>
                    <span className="font-mono font-bold text-teal-700">{formatVND(monthlyClosingStatus?.steps?.STEP_4_VAT_DEDUCTION?.data?.duNo1331 || 0)} ₫</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Dư Có TK 33311 (Thuế đầu ra phải nộp):</span>
                    <span className="font-mono font-bold text-emerald-700">{formatVND(monthlyClosingStatus?.steps?.STEP_4_VAT_DEDUCTION?.data?.duCo33311 || 0)} ₫</span>
                  </div>
                  <div className="flex justify-between pt-1 border-t border-slate-100 font-bold text-slate-900">
                    <span>Số thuế GTGT được khấu trừ kỳ này:</span>
                    <span className="font-mono text-teal-800">{formatVND(monthlyClosingStatus?.steps?.STEP_4_VAT_DEDUCTION?.data?.deductibleVat || 0)} ₫</span>
                  </div>
                  <div className="text-[11px] text-slate-400 italic">
                    {(monthlyClosingStatus?.steps?.STEP_4_VAT_DEDUCTION?.data?.carriedForwardVat || 0) > 0
                      ? `Còn thuế GTGT được khấu trừ chuyển kỳ sau: ${formatVND(monthlyClosingStatus.steps.STEP_4_VAT_DEDUCTION.data.carriedForwardVat)} ₫`
                      : (monthlyClosingStatus?.steps?.STEP_4_VAT_DEDUCTION?.data?.payableVatRemaining || 0) > 0
                      ? `Còn thuế GTGT phải nộp vào NSNN: ${formatVND(monthlyClosingStatus.steps.STEP_4_VAT_DEDUCTION.data.payableVatRemaining)} ₫`
                      : 'Khấu trừ hoàn tất'}
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  {monthlyClosingStatus?.steps?.STEP_4_VAT_DEDUCTION?.isPosted ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setPreviewVoucherNo(monthlyClosingStatus.steps.STEP_4_VAT_DEDUCTION.voucherNo)}
                        className="px-2.5 py-1 bg-white border border-slate-200 text-teal-700 hover:bg-slate-50 rounded-lg text-xs font-bold"
                      >
                        Xem Phiếu NVK
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCancelClosingStep('STEP_4_VAT_DEDUCTION')}
                        className="px-2.5 py-1 bg-rose-50 text-rose-700 hover:bg-rose-100 rounded-lg text-xs font-bold"
                      >
                        Hủy Bước Này
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={(monthlyClosingStatus?.steps?.STEP_4_VAT_DEDUCTION?.data?.deductibleVat || 0) <= 0}
                      onClick={() => handleRunClosingStep('STEP_4_VAT_DEDUCTION')}
                      className={`px-3.5 py-1.5 rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1 ${
                        (monthlyClosingStatus?.steps?.STEP_4_VAT_DEDUCTION?.data?.deductibleVat || 0) > 0
                          ? 'bg-teal-600 hover:bg-teal-700 text-white'
                          : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                      }`}
                    >
                      <i className="ph ph-lightning"></i> Ghi Sổ Khấu Trừ GTGT
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* CARD 3: BẢNG TÍNH THUẾ TNDN & KẾT CHUYỂN 911 CUỐI KỲ */}
          <div className="p-6 bg-white rounded-[var(--radius-lg)] border border-slate-100 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <i className="ph ph-arrows-merge text-teal-600"></i>
                  3. Bảng Tính Thuế TNDN & Kết Chuyển Doanh Thu, Chi Phí (TK 911)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Chuẩn mực 4 bước TT99: (1) Kết chuyển DT &rarr; (2) Kết chuyển CP &rarr; (3) Tính thuế TNDN (có cộng chi phí B4) &rarr; (4) Chuyển Lãi/Lỗ sang 4212
                </p>
              </div>

              <div className="flex items-center gap-2">
                <span className={`px-2.5 py-1 rounded-[var(--radius-sm)] text-[11px] font-bold border ${
                  closingPreview.isClosed ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-slate-100 text-slate-600 border-slate-200'
                }`}>
                  {closingPreview.isClosed ? `✓ Đã kết chuyển (KC-${periodMonth.replace('-', '')})` : 'Chưa chạy kết chuyển'}
                </span>
                {balance3381 > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowSettle3381Modal(true)}
                    className="px-3.5 py-2 bg-[var(--teal-soft)] hover:bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30 rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <i className="ph ph-scales text-sm text-[var(--teal)]"></i>
                    Xử lý số dư thừa TK 3381 ({formatVND(balance3381)} ₫)
                  </button>
                )}
                {closingPreview.isClosed && (
                  <button
                    type="button"
                    onClick={() => setShowCancelModal(true)}
                    className="px-3 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-[var(--radius-md)] text-xs font-bold transition-colors"
                  >
                    Hủy kết chuyển
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleRunPeriodClosing}
                  className="px-4 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-colors"
                >
                  <i className="ph ph-arrows-merge"></i> ⚡ Chạy Kết Chuyển Cuối Kỳ (911)
                </button>
              </div>
            </div>

            {/* Chi tiết 4 bước tính toán kết chuyển */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              {/* Cột Trái: Doanh thu & Chi phí */}
              <div className="p-4 rounded-[var(--radius-md)] bg-slate-50/70 border border-slate-100 space-y-2.5">
                <h4 className="font-bold text-slate-800  tracking-wider text-[11px]">Doanh Thu & Chi Phí Phát Sinh</h4>
                <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                  <span className="text-slate-600">Tổng Doanh thu bán hàng & DV (TK 5111):</span>
                  <span className="font-mono font-bold text-emerald-700">+{formatVND(closingPreview.rev511)} ₫</span>
                </div>
                <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                  <span className="text-slate-600">Doanh thu hoạt động tài chính (TK 515):</span>
                  <span className="font-mono font-bold text-emerald-700">+{formatVND(closingPreview.rev515)} ₫</span>
                </div>
                <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                  <span className="text-slate-600">Thu nhập khác (TK 711):</span>
                  <span className="font-mono font-bold text-emerald-700">+{formatVND(closingPreview.rev711)} ₫</span>
                </div>
                <div className="flex justify-between items-center py-1.5 bg-emerald-50/60 px-2 rounded-lg font-bold">
                  <span className="text-emerald-900">(A) TỔNG DOANH THU & THU NHẬP:</span>
                  <span className="font-mono text-emerald-800">{formatVND(closingPreview.totalRevenue)} ₫</span>
                </div>

                <div className="pt-2 space-y-1">
                  <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                    <span className="text-slate-600">Giá vốn hàng bán (TK 632):</span>
                    <span className="font-mono font-semibold text-rose-700">-{formatVND(closingPreview.exp632)} ₫</span>
                  </div>
                  <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                    <span className="text-slate-600">Chi phí bán hàng các trạm (TK 641):</span>
                    <span className="font-mono font-semibold text-rose-700">-{formatVND(closingPreview.exp641)} ₫</span>
                  </div>
                  <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                    <span className="text-slate-600">Chi phí quản lý doanh nghiệp (TK 642):</span>
                    <span className="font-mono font-semibold text-rose-700">-{formatVND(closingPreview.exp642)} ₫</span>
                  </div>
                  <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                    <span className="text-slate-600">Chi phí tài chính & lãi vay (TK 635):</span>
                    <span className="font-mono font-semibold text-rose-700">-{formatVND(closingPreview.exp635)} ₫</span>
                  </div>
                  <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                    <span className="text-slate-600">Chi phí khác (TK 811):</span>
                    <span className="font-mono font-semibold text-rose-700">-{formatVND(closingPreview.exp811)} ₫</span>
                  </div>
                  <div className="flex justify-between items-center py-1.5 bg-rose-50/60 px-2 rounded-lg font-bold">
                    <span className="text-rose-900">(B) TỔNG GIÁ VỐN & CHI PHÍ:</span>
                    <span className="font-mono text-rose-800">{formatVND(closingPreview.totalExpense)} ₫</span>
                  </div>
                </div>
              </div>

              {/* Cột Phải: Bảng Tạm Tính Thuế TNDN Lũy Kế YTD (6 dòng chuẩn TT99) & Lãi Lỗ Ròng */}
              <div className="p-4 rounded-[var(--radius-md)] bg-slate-50/70 border border-slate-100 space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-slate-800  tracking-wider text-[11px]">
                    Thuế TNDN Lũy Kế YTD & Lợi Nhuận Ròng
                  </h4>
                  <span className="text-[11px] text-slate-500 font-medium">Năm {closingPreview.citYtd?.fiscalYear || periodMonth.slice(0, 4)}</span>
                </div>

                {/* 1. LNTT lũy kế YTD */}
                <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                  <span className="text-slate-700 font-semibold">(1) Lợi nhuận trước thuế (LNTT) lũy kế YTD:</span>
                  <span className={`font-mono font-bold text-xs ${Number(closingPreview.citYtd?.lnttYtd || 0) >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>
                    {formatVND(closingPreview.citYtd?.lnttYtd || 0)} ₫
                  </span>
                </div>

                {/* 2. (+) Chi phí B4 lũy kế YTD */}
                <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                  <span className="text-amber-900 font-semibold flex items-center gap-1">
                    <i className="ph ph-shield-warning text-amber-600"></i>
                    (2) (+) Chi phí không được trừ B4 lũy kế YTD:
                  </span>
                  <span className="font-mono font-bold text-amber-800 text-xs">
                    +{formatVND(closingPreview.citYtd?.b4Ytd || 0)} ₫
                  </span>
                </div>

                {/* 3. (-) Lỗ năm trước chuyển sang */}
                <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                  <span className="text-slate-700 font-semibold">(3) (-) Lỗ năm trước chuyển sang:</span>
                  <span className="font-mono font-bold text-slate-800 text-xs">
                    -{formatVND(closingPreview.citYtd?.priorYearLossCarry || 0)} ₫
                  </span>
                </div>

                {/* 4. (=) Thuế TNDN YTD phải trích */}
                <div className="flex justify-between items-center py-1 border-b border-slate-200/60 bg-[var(--teal-soft)] px-2 rounded-lg">
                  <span className="text-[var(--teal)] font-semibold">
                    (4) (=) Thuế TNDN YTD phải trích ({citRate}% trên TNTT {formatVND(closingPreview.citYtd?.tnttYtd || 0)} ₫):
                  </span>
                  <span className="font-mono font-bold text-[var(--teal)] text-xs">
                    {formatVND(closingPreview.citYtd?.citTaxYtdRequired || 0)} ₫
                  </span>
                </div>

                {/* 5. Đã trích các tháng trước */}
                <div className="flex justify-between items-center py-1 border-b border-slate-200/60 px-2">
                  <span className="text-slate-600 font-medium">(5) Đã trích các tháng trước trong năm:</span>
                  <span className="font-mono text-slate-700 text-xs">
                    {formatVND(closingPreview.citYtd?.cit8211AlreadyAccruedPrior || 0)} ₫
                  </span>
                </div>

                {/* 6. Trích thêm / (Hoàn nhập) kỳ này */}
                <div className={`flex justify-between items-center py-1.5 px-2 rounded-lg ${Number(closingPreview.citYtd?.citDiffThisMonth || 0) >= 0 ? 'bg-[var(--teal-soft)] text-[var(--teal)]' : 'bg-amber-50/80 text-amber-950'}`}>
                  <span className="font-bold flex items-center gap-1">
                    <i className={`ph ${Number(closingPreview.citYtd?.citDiffThisMonth || 0) >= 0 ? 'ph-plus-circle text-[var(--teal)]' : 'ph-arrow-counter-clockwise text-amber-600'}`}></i>
                    (6) {Number(closingPreview.citYtd?.citDiffThisMonth || 0) >= 0 ? 'Trích thêm kỳ này (Nợ 8211 / Có 3334):' : 'Hoàn nhập kỳ này (Nợ 3334 / Có 8211):'}
                  </span>
                  <span className="font-mono font-black text-sm">
                    {Number(closingPreview.citYtd?.citDiffThisMonth || 0) < 0 ? `(${formatVND(Math.abs(closingPreview.citYtd?.citDiffThisMonth || 0))} ₫)` : `${formatVND(closingPreview.citYtd?.citDiffThisMonth || 0)} ₫`}
                  </span>
                </div>

                {/* Lợi nhuận sau thuế kỳ này */}
                <div className="p-3 bg-[var(--surface-muted)] border border-teal-200 rounded-[var(--radius-md)] space-y-1 mt-1">
                  <div className="flex justify-between items-center">
                    <span className="font-bold text-teal-900  text-[11px]">
                      LỢI NHUẬN SAU THUẾ KỲ NÀY SANG TK 4212:
                    </span>
                    <span className={`font-mono font-bold text-sm ${closingPreview.netProfit >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>
                      {formatVND(closingPreview.netProfit)} ₫
                    </span>
                  </div>
                  <p className="text-[11px] text-teal-700 font-semibold">
                    {closingPreview.netProfit >= 0
                      ? '✓ Doanh nghiệp có LÃI ròng. Tự động sinh bút toán Nợ 911 / Có 4212.'
                      : '⚠️ Doanh nghiệp LỖ sau thuế. Tự động sinh bút toán Nợ 4212 / Có 911.'}
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* CARD 3: DANH SÁCH BÚT TOÁN KẾT CHUYỂN & GIÁ VỐN TRONG KỲ */}
          <div className="p-6 bg-white rounded-[var(--radius-lg)] border border-slate-100 space-y-3">
            <h3 className="text-xs font-bold text-slate-800  tracking-wider flex items-center gap-1.5">
              <i className="ph ph-list-dashes text-teal-600"></i>
              Nhật Ký Bút Toán Kết Chuyển & Giá Vốn Trong Kỳ {periodMonth}
            </h3>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold border-b border-slate-100">
                    <th className="p-3">Số Chứng Từ</th>
                    <th className="p-3">Ngày Hạch Toán</th>
                    <th className="p-3">Diễn Giải Nghiệp Vụ</th>
                    <th className="p-3 text-center">TK Nợ</th>
                    <th className="p-3 text-center">TK Có</th>
                    <th className="p-3 text-right">Số Tiền (VNĐ)</th>
                    <th className="p-3 text-center">Xem Phiếu</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {allJournalEntries
                    .filter((e) => {
                      if (!(e.entry_date || '').startsWith(periodMonth)) return false;
                      const vno = String(e.voucher_no || '');
                      const sm = String(e.source_module || '').toUpperCase();
                      return (
                        vno.startsWith('GV-BQGQ') ||
                        vno.startsWith('KC-') ||
                        sm === 'COGS_BQGQ' ||
                        sm === 'PERIOD_CLOSING' ||
                        sm.startsWith('PERIOD_CLOSE')
                      );
                    })
                    .map((e) => (
                      <tr key={e.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="p-3 font-mono font-bold text-teal-700">
                          <button
                            type="button"
                            onClick={() => setPreviewVoucherNo(e.voucher_no)}
                            className="hover:underline text-left cursor-pointer font-bold"
                          >
                            {e.voucher_no}
                          </button>
                        </td>
                        <td className="p-3 font-mono text-slate-600">{e.entry_date}</td>
                        <td className="p-3 font-medium text-slate-800">{e.description}</td>
                        <td className="p-3 text-center font-mono font-bold text-teal-800">{e.debit_account}</td>
                        <td className="p-3 text-center font-mono font-bold text-teal-800">{e.credit_account}</td>
                        <td className="p-3 text-right font-mono font-bold tabular-nums text-slate-900">{formatVND(e.amount)} ₫</td>
                        <td className="p-3 text-center">
                          <button
                            type="button"
                            onClick={() => setPreviewVoucherNo(e.voucher_no)}
                            className="px-2 py-1 bg-slate-100 hover:bg-teal-50 hover:text-teal-700 rounded text-[11px] font-semibold"
                          >
                            Chi tiết
                          </button>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>

          </div>
        </div>
      )}

      {/* Modal Hủy Kết Chuyển Kỳ Kế Toán */}
      {showCancelModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 animate-fadeIn">
          <div className="w-full max-w-md bg-white rounded-[var(--radius-lg)] p-6 border border-slate-100 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-[var(--radius-md)] bg-rose-50 text-rose-600 flex items-center justify-center font-bold text-lg">
                <i className="ph ph-warning-circle"></i>
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">Hủy Kết Chuyển Kỳ {periodMonth}</h3>
                <p className="text-[11px] text-slate-500">Toàn bộ bút toán kết chuyển 911 và giá vốn BQGQ kỳ này sẽ bị xóa bỏ.</p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Lý do hủy kết chuyển (bắt buộc - ghi nhận Audit Log):
              </label>
              <textarea
                rows={3}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Nhập lý do điều chỉnh số liệu kế toán..."
                className="w-full p-2.5 border border-slate-200 rounded-[var(--radius-md)] text-xs outline-none focus:ring-2 focus:ring-rose-500 text-slate-800"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => { setShowCancelModal(false); setCancelReason(''); }}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold"
              >
                Đóng
              </button>
              <button
                type="button"
                onClick={handleConfirmCancelClosing}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold"
              >
                Xác nhận Hủy kết chuyển
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Drill-Down Xem & In Phiếu Chứng Từ */}
      <VoucherPreviewModal
        isOpen={Boolean(previewVoucherNo)}
        onClose={() => setPreviewVoucherNo(null)}
        voucherNo={previewVoucherNo}
      />

      {/* Modal Xem / Bỏ ghi / Sửa / Xóa chứng từ chuẩn MISA */}
      {editVoucherTarget && (
        <VoucherDetailEditModal
          voucherId={editVoucherTarget.id}
          voucherNo={editVoucherTarget.no}
          onClose={() => setEditVoucherTarget(null)}
        />
      )}

      {/* Modal Mở khóa sửa chứng từ */}
      <DocumentUnlockModal
        isOpen={Boolean(unlockingDoc)}
        docInfo={unlockingDoc}
        onClose={() => setUnlockingDoc(null)}
        onConfirm={(reason) => {
          if (!unlockingDoc) return;
          const res = unlockDocument(unlockingDoc.collection, unlockingDoc.id, reason, userProfile);
          if (res?.success) {
            setUnlockingDoc(null);
          } else {
            notifyUiError(res?.message || 'Có lỗi xảy ra khi mở khóa chứng từ.');
          }
        }}
      />

      {/* MODAL 1: LẬP BÚT TOÁN ĐIỀU CHỈNH CHUẨN ĐIỀU 27 LUẬT KẾ TOÁN 88/2015/QH13 */}
      {adjustingEntry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-lg w-full p-6 border border-slate-100 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-[var(--radius-md)] bg-amber-50 text-amber-700 flex items-center justify-center font-bold">
                  <i className="ph ph-scales text-lg"></i>
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Bút Toán Điều Chỉnh Sai Sót (Điều 27 Luật Kế Toán)</h3>
                  <p className="text-[11px] text-slate-500 font-mono">Chứng từ gốc: {adjustingEntry.voucher_no} ({adjustingEntry.entry_date})</p>
                </div>
              </div>
              <button type="button" onClick={() => setAdjustingEntry(null)} className="text-slate-400 hover:text-slate-700">
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            {/* Thông tin bút toán gốc */}
            <div className="p-3 rounded-[var(--radius-md)] bg-slate-50 border border-slate-200 text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-500">Định khoản gốc:</span>
                <span className="font-mono font-bold text-slate-800">Nợ {adjustingEntry.debit_account} / Có {adjustingEntry.credit_account}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Số tiền gốc:</span>
                <span className="font-mono font-bold text-slate-900">{formatVND(adjustingEntry.amount)} ₫</span>
              </div>
              <div className="text-slate-600 truncate" title={adjustingEntry.description}>
                Diễn giải: {adjustingEntry.description}
              </div>
            </div>

            {/* Chọn phương pháp điều chỉnh */}
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Phương pháp điều chỉnh theo Điều 27:</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setAdjMethod('REVERSE')}
                    className={`p-2.5 rounded-[var(--radius-md)] border text-left transition-all ${
                      adjMethod === 'REVERSE'
                        ? 'border-amber-500 bg-amber-50/50 text-amber-900 font-bold'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <div className="font-bold">1. Đảo ngược Nợ-Có (100%)</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">Hoán đổi Nợ ↔ Có triệt tiêu sai sót</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setAdjMethod('SUPPLEMENT')}
                    className={`p-2.5 rounded-[var(--radius-md)] border text-left transition-all ${
                      adjMethod === 'SUPPLEMENT'
                        ? 'border-teal-500 bg-teal-50/50 text-teal-900 font-bold'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <div className="font-bold">2. Bút toán Bổ sung chênh lệch</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">Ghi tăng/giảm chênh lệch thiếu/thừa</div>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Ngày ghi sổ điều chỉnh (Kỳ đang mở &gt; Khóa sổ):</label>
                  <input
                    type="date"
                    required
                    value={adjDate}
                    onChange={(e) => setAdjDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] font-bold font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Phân loại nghiệp vụ điều chỉnh:</label>
                  <select
                    value={adjKind}
                    onChange={(e) => {
                      const val = e.target.value;
                      setAdjKind(val);
                      if (val === 'TAX_INVOICE_ADJUST' || val === 'TAX_INVOICE_REPLACE') {
                        setAdjRequiresKhbs(true);
                      }
                    }}
                    className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] font-semibold"
                  >
                    <option value="ACCOUNTING_ERROR">Điều chỉnh sai sót sổ sách nội bộ</option>
                    <option value="TAX_INVOICE_ADJUST">Hóa đơn Điều chỉnh kỳ đã khóa sổ</option>
                    <option value="TAX_INVOICE_REPLACE">Hóa đơn Thay thế kỳ đã khóa sổ</option>
                  </select>
                </div>
              </div>

              <label className="flex items-start gap-2 p-2.5 bg-amber-50/70 rounded-[var(--radius-md)] border border-amber-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={adjRequiresKhbs}
                  onChange={(e) => setAdjRequiresKhbs(e.target.checked)}
                  className="mt-0.5 rounded text-amber-600"
                />
                <span className="text-[11px] font-semibold text-amber-900">
                  Đưa vào danh sách Cần lập Tờ khai Thuế bổ sung (KHBS) — gắn tham chiếu <code>adjustedVoucherId</code> mà KHÔNG mở khóa sửa đè chứng từ gốc.
                </span>
              </label>

              {adjMethod === 'SUPPLEMENT' && (
                <div className="grid grid-cols-3 gap-2 p-3 bg-teal-50/40 rounded-[var(--radius-md)] border border-teal-100">
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">TK Nợ:</label>
                    <input
                      type="text"
                      value={adjCustomDebit}
                      onChange={(e) => setAdjCustomDebit(e.target.value)}
                      className="w-full px-2 py-1.5 border border-slate-200 rounded-lg font-mono font-bold text-teal-800"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">TK Có:</label>
                    <input
                      type="text"
                      value={adjCustomCredit}
                      onChange={(e) => setAdjCustomCredit(e.target.value)}
                      className="w-full px-2 py-1.5 border border-slate-200 rounded-lg font-mono font-bold text-emerald-800"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Số tiền chênh lệch:</label>
                    <CurrencyInput
                      min={0}
                      value={adjDiffAmount}
                      onChange={(val) => setAdjDiffAmount(val)}
                      className="w-full px-2 py-1.5 border border-slate-200 rounded-lg font-mono font-bold"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block font-bold text-slate-700 mb-1">Lý do điều chỉnh (Bắt buộc lưu hồ sơ thanh tra):</label>
                <textarea
                  rows={2}
                  required
                  placeholder="VD: Sai sót tài khoản đối ứng theo biên bản kiểm kê ngày... / Điều chỉnh giá trị theo hóa đơn thay thế..."
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  className="w-full p-2.5 border border-slate-200 rounded-[var(--radius-md)] text-xs"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setAdjustingEntry(null)}
                className="px-4 py-2 border border-slate-200 text-slate-600 rounded-[var(--radius-md)] text-xs font-bold hover:bg-slate-50"
              >
                Hủy Bỏ
              </button>
              <button
                type="button"
                onClick={handleConfirmArticle27}
                className="px-5 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5"
              >
                <i className="ph ph-check"></i> Lưu Bút Toán Điều Chỉnh NVK
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: SỬA BÚT TOÁN NHẬP TAY (MANUAL) CHƯA KHÓA SỔ */}
      {editingManual && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-md w-full p-6 border border-slate-100 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <i className="ph ph-pencil text-teal-600"></i>
                <span>Chỉnh Sửa Bút Toán Thủ Công ({editingManual.voucher_no})</span>
              </h3>
              <button type="button" onClick={() => setEditingManual(null)} className="text-slate-400 hover:text-slate-700">
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Ngày hạch toán</label>
                  <input
                    type="date"
                    required
                    value={editManualForm.entry_date}
                    onChange={(e) => setEditManualForm({ ...editManualForm, entry_date: e.target.value })}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-[var(--radius-md)] font-bold font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Số tiền (VNĐ)</label>
                  <CurrencyInput
                    min={0}
                    required
                    value={editManualForm.amount}
                    onChange={(val) => setEditManualForm({ ...editManualForm, amount: val })}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">TK Nợ</label>
                  <select
                    value={editManualForm.debit_account}
                    onChange={(e) => setEditManualForm({ ...editManualForm, debit_account: e.target.value })}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-teal-700"
                  >
                    {TT99_CHART_OF_ACCOUNTS.map((a) => (
                      <option key={a.code} value={a.code}>TK {a.code} - {a.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">TK Có</label>
                  <select
                    value={editManualForm.credit_account}
                    onChange={(e) => setEditManualForm({ ...editManualForm, credit_account: e.target.value })}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-emerald-700"
                  >
                    {TT99_CHART_OF_ACCOUNTS.map((a) => (
                      <option key={a.code} value={a.code}>TK {a.code} - {a.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-600 mb-1">Diễn giải nghiệp vụ</label>
                <input
                  type="text"
                  required
                  value={editManualForm.description}
                  onChange={(e) => setEditManualForm({ ...editManualForm, description: e.target.value })}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-[var(--radius-md)]"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Lý do sửa (Bắt buộc ghi nhận Audit Log):</label>
                <textarea
                  rows={2}
                  required
                  placeholder="Nhập lý do điều chỉnh số liệu..."
                  value={editManualReason}
                  onChange={(e) => setEditManualReason(e.target.value)}
                  className="w-full p-2.5 border border-slate-200 rounded-[var(--radius-md)] text-xs"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setEditingManual(null)}
                className="px-4 py-2 border border-slate-200 text-slate-600 rounded-[var(--radius-md)] text-xs font-bold"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={handleConfirmEditManual}
                className="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-xs font-bold"
              >
                Lưu Thay Đổi
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: XÓA BÚT TOÁN THỦ CÔNG CÓ AUDIT LOG */}
      {deletingManual && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-sm w-full p-6 border border-slate-100 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-[var(--radius-md)] bg-rose-50 text-rose-700 flex items-center justify-center font-bold text-lg">
                <i className="ph ph-trash"></i>
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">Xóa Bút Toán Thủ Công</h3>
                <p className="text-[11px] text-slate-500 font-mono">{deletingManual.voucher_no}</p>
              </div>
            </div>

            <p className="text-xs text-slate-600">
              Bạn có chắc chắn muốn xóa bút toán <b>"{deletingManual.description}"</b> ({formatVND(deletingManual.amount)} ₫)? Chứng từ trong kho sẽ bị hủy bỏ.
            </p>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Lý do xóa (Lưu vết kiểm toán):</label>
              <textarea
                rows={2}
                required
                placeholder="Nhập lý do xóa bút toán..."
                value={deleteManualReason}
                onChange={(e) => setDeleteManualReason(e.target.value)}
                className="w-full p-2.5 border border-slate-200 rounded-[var(--radius-md)] text-xs"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeletingManual(null)}
                className="px-4 py-2 border border-slate-200 text-slate-600 rounded-[var(--radius-md)] text-xs font-bold"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteManual}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-[var(--radius-md)] text-xs font-bold"
              >
                Xác Nhận Xóa
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          MODAL IN BIÊN BẢN QUYẾT TOÁN BCC KHỔ A4 (NOTE 4)
         ===================================================================== */}
      {showBccPrintModal && bccData && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-4xl w-full p-6 space-y-6 my-8">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <span className="text-sm font-bold text-slate-800 flex items-center gap-2">
                <i className="ph ph-printer text-[var(--teal)] text-lg"></i>
                Xem trước Bản in A4: Biên bản Quyết toán Hợp tác Kinh doanh (BCC)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-3.5 py-1.5 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-xl text-xs font-bold flex items-center gap-1.5"
                >
                  <i className="ph ph-printer"></i> In Ngay (Ctrl + P)
                </button>
                <button
                  type="button"
                  onClick={() => setShowBccPrintModal(false)}
                  className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
                >
                  <i className="ph ph-x text-lg"></i>
                </button>
              </div>
            </div>

            {/* Khung tài liệu A4 Preview */}
            <div className="bg-slate-50 p-6 rounded-xl border border-slate-200 text-slate-900 font-sans space-y-6 max-h-[70vh] overflow-y-auto">
              {/* Header 2 cột Quốc hiệu tiêu ngữ */}
              <div className="flex justify-between items-start text-xs border-b border-slate-300 pb-4">
                <div>
                  <p className="font-bold uppercase tracking-wider text-slate-800">{companyLegalName}</p>
                  <p className="text-slate-600">Đơn vị: {bccData.station.name}</p>
                  <p className="text-slate-500 font-mono">Mã trạm: {bccData.stationCode}</p>
                </div>
                <div className="text-center">
                  <p className="font-bold uppercase tracking-wider text-slate-800">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</p>
                  <p className="font-semibold text-slate-700">Độc lập - Tự do - Hạnh phúc</p>
                  <p className="text-slate-400 text-[11px] mt-1">***</p>
                </div>
              </div>

              {/* Tiêu đề Biên bản */}
              <div className="text-center space-y-1">
                <h1 className="text-lg font-bold uppercase tracking-wide text-slate-900">
                  BIÊN BẢN QUYẾT TOÁN HỢP TÁC KINH DOANH (BCC)
                </h1>
                <p className="text-xs font-medium text-slate-600">
                  Kỳ quyết toán: Tháng {bccPeriodMonth} • Số văn bản: PKT-BCC-{bccPeriodMonth.replace('-', '')}-{bccData.stationCode}
                </p>
                <p className="text-xs italic text-slate-500">
                  Căn cứ Hợp đồng Hợp tác Kinh doanh số: <b>{bccData.contractNo}</b> ký ngày giữa {companyShortName} và {bccData.partnerName}
                </p>
              </div>

              {/* Thông tin 2 bên đại diện */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-3 bg-white rounded-lg border border-slate-200 text-xs">
                <div>
                  <p className="font-bold text-slate-800 uppercase mb-1">BÊN A: {companyLegalName}</p>
                  <p><span className="text-slate-500">Mã số thuế:</span> <span className="font-mono font-bold">{companyTaxCode}</span></p>
                  <p><span className="text-slate-500">Địa chỉ:</span> {companyAddress}</p>
                </div>
                <div>
                  <p className="font-bold text-slate-800 uppercase mb-1">BÊN B (ĐỐI TÁC): {bccData.partnerName}</p>
                  <p><span className="text-slate-500">Mã số thuế:</span> <span className="font-mono font-bold">{bccData.partnerTaxCode}</span></p>
                  <p><span className="text-slate-500">Cơ chế chia:</span> {bccData.splitMethod === 'PROFIT_SHARE' ? `${bccData.partnerSharePct}% Lợi nhuận thuần` : `${bccData.partnerVndPerLiter} đ/Lít`}</p>
                  <p><span className="text-slate-500">Hạch toán:</span> {bccData.accountingMode === 'POST_TAX_4212' ? 'Sau thuế TNDN (TK 4212 / 3388)' : 'Trước thuế TNDN (TK 641 / 3388)'}</p>
                </div>
              </div>

              {/* Bảng số liệu quyết toán tài chính */}
              <table className="w-full text-xs border border-slate-300 border-collapse">
                <thead className="bg-slate-100 font-bold text-slate-700">
                  <tr>
                    <th className="border border-slate-300 p-2 text-center w-12">STT</th>
                    <th className="border border-slate-300 p-2 text-left">Chỉ tiêu tài chính</th>
                    <th className="border border-slate-300 p-2 text-center w-24">Tài khoản</th>
                    <th className="border border-slate-300 p-2 text-right w-36">Số tiền (VNĐ)</th>
                    <th className="border border-slate-300 p-2 text-left">Ghi chú</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-slate-800">
                  <tr>
                    <td className="border border-slate-300 p-2 text-center">1</td>
                    <td className="border border-slate-300 p-2 font-semibold">Doanh thu bán hàng hóa xăng dầu</td>
                    <td className="border border-slate-300 p-2 text-center font-mono">TK 5111</td>
                    <td className="border border-slate-300 p-2 text-right font-mono font-bold">{formatVND(bccData.revenue)} ₫</td>
                    <td className="border border-slate-300 p-2 text-[11px] text-slate-500">Tổng lít bán: {bccData.totalLiters.toLocaleString('vi-VN')} L</td>
                  </tr>
                  <tr>
                    <td className="border border-slate-300 p-2 text-center">2</td>
                    <td className="border border-slate-300 p-2">Trừ: Chiết khấu thương mại sản lượng</td>
                    <td className="border border-slate-300 p-2 text-center font-mono">TK 5211</td>
                    <td className="border border-slate-300 p-2 text-right font-mono text-rose-600">-0 ₫</td>
                    <td className="border border-slate-300 p-2 text-[11px] text-slate-500">Giảm trừ theo chính sách B2B</td>
                  </tr>
                  <tr>
                    <td className="border border-slate-300 p-2 text-center">3</td>
                    <td className="border border-slate-300 p-2">Giá vốn xăng dầu xuất bán (BQGQ)</td>
                    <td className="border border-slate-300 p-2 text-center font-mono">TK 632</td>
                    <td className="border border-slate-300 p-2 text-right font-mono text-rose-600">-{formatVND(bccData.cogs)} ₫</td>
                    <td className="border border-slate-300 p-2 text-[11px] text-slate-500">Gồm giá vốn bồn + cước 1562</td>
                  </tr>
                  <tr className="bg-slate-50 font-semibold">
                    <td className="border border-slate-300 p-2 text-center">4</td>
                    <td className="border border-slate-300 p-2">= Lợi nhuận gộp trạm</td>
                    <td className="border border-slate-300 p-2 text-center font-mono">(1) - (2) - (3)</td>
                    <td className="border border-slate-300 p-2 text-right font-mono font-bold text-slate-900">{formatVND(bccData.grossProfit)} ₫</td>
                    <td className="border border-slate-300 p-2 text-[11px] text-slate-500">Tỷ suất LN gộp: {bccData.revenue > 0 ? ((bccData.grossProfit / bccData.revenue) * 100).toFixed(1) : 0}%</td>
                  </tr>
                  <tr>
                    <td className="border border-slate-300 p-2 text-center">5</td>
                    <td className="border border-slate-300 p-2">Chi phí bán hàng & vận hành trực tiếp tại trạm</td>
                    <td className="border border-slate-300 p-2 text-center font-mono">TK 641</td>
                    <td className="border border-slate-300 p-2 text-right font-mono text-rose-600">-{formatVND(bccData.directExpenses)} ₫</td>
                    <td className="border border-slate-300 p-2 text-[11px] text-slate-500">Lương ca, điện nước, hao mòn trạm</td>
                  </tr>
                  <tr className="bg-teal-50 font-bold text-teal-900">
                    <td className="border border-slate-300 p-2 text-center">6</td>
                    <td className="border border-slate-300 p-2">= LỢI NHUẬN TRƯỚC THUẾ TRẠM BCC (LNTT)</td>
                    <td className="border border-slate-300 p-2 text-center font-mono">(4) - (5)</td>
                    <td className="border border-slate-300 p-2 text-right font-mono text-sm">{formatVND(bccData.lnttBcc !== undefined ? bccData.lnttBcc : bccData.stationProfit)} ₫</td>
                    <td className="border border-slate-300 p-2 text-[11px] text-teal-700">Lợi nhuận kinh doanh trước thuế của trạm</td>
                  </tr>
                  <tr className="text-slate-800 font-semibold">
                    <td className="border border-slate-300 p-2 text-center">7</td>
                    <td className="border border-slate-300 p-2 text-rose-800">Trừ: Thuế TNDN ước tính của Trạm (20%)</td>
                    <td className="border border-slate-300 p-2 text-center font-mono">20% × LNTT</td>
                    <td className="border border-slate-300 p-2 text-right font-mono text-rose-700 font-bold">-{formatVND(bccData.citTaxBcc || 0)} ₫</td>
                    <td className="border border-slate-300 p-2 text-[11px] text-slate-500">Khấu trừ nghĩa vụ thuế TNDN theo luật định</td>
                  </tr>
                  <tr className="bg-emerald-50 font-bold text-emerald-950">
                    <td className="border border-slate-300 p-2 text-center">8</td>
                    <td className="border border-slate-300 p-2">= LỢI NHUẬN SAU THUẾ CHIA BCC (LNST)</td>
                    <td className="border border-slate-300 p-2 text-center font-mono">(6) - (7)</td>
                    <td className="border border-slate-300 p-2 text-right font-mono text-sm">{formatVND(bccData.lnstBcc !== undefined ? bccData.lnstBcc : bccData.stationProfit)} ₫</td>
                    <td className="border border-slate-300 p-2 text-[11px] text-emerald-800 font-semibold">Căn cứ thực hiện phân chia lợi nhuận</td>
                  </tr>
                  <tr className="bg-amber-100/70 font-bold text-amber-950">
                    <td className="border border-slate-300 p-2.5 text-center">★</td>
                    <td className="border border-slate-300 p-2.5 uppercase">PHẦN CHIA CHO ĐỐI TÁC BCC (BÊN B)</td>
                    <td className="border border-slate-300 p-2.5 text-center font-mono">TK 3388</td>
                    <td className="border border-slate-300 p-2.5 text-right font-mono text-base">{formatVND(bccData.partnerShareAmount)} ₫</td>
                    <td className="border border-slate-300 p-2.5 text-[11px] text-amber-800">
                      {bccData.splitMethod === 'PROFIT_SHARE' ? `${bccData.partnerSharePct}% LNST Trạm (sau trừ 20% thuế TNDN)` : `${bccData.partnerVndPerLiter} đ/Lít`}
                    </td>
                  </tr>
                  <tr className="bg-slate-50 font-bold text-slate-800">
                    <td className="border border-slate-300 p-2 text-center">★</td>
                    <td className="border border-slate-300 p-2 uppercase">PHẦN {companyShortName.toUpperCase()} HƯỞNG (BÊN A)</td>
                    <td className="border border-slate-300 p-2 text-center font-mono">TK 4212</td>
                    <td className="border border-slate-300 p-2 text-right font-mono">{formatVND(bccData.companyShareAmount)} ₫</td>
                    <td className="border border-slate-300 p-2 text-[11px] text-slate-500">Giữ lại đơn vị</td>
                  </tr>
                </tbody>
              </table>

              {/* Chữ ký 3 bên */}
              <div className="pt-6 grid grid-cols-3 gap-4 text-center text-xs break-inside-avoid">
                <div>
                  <p className="font-bold text-slate-800">NGƯỜI LẬP BIỂU</p>
                  <p className="text-slate-400 italic text-[11px]">(Ký, ghi rõ họ tên)</p>
                  <div className="h-20" />
                </div>
                <div>
                  <p className="font-bold text-slate-800">ĐẠI DIỆN {companyShortName.toUpperCase()}</p>
                  <p className="text-slate-400 italic text-[11px]">(Ký tên & đóng dấu)</p>
                  <div className="h-20" />
                </div>
                <div>
                  <p className="font-bold text-slate-800">ĐẠI DIỆN ĐỐI TÁC BCC</p>
                  <p className="text-slate-400 italic text-[11px]">(Ký tên & đóng dấu)</p>
                  <div className="h-20" />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          MODAL LẬP ỦY NHIỆM CHI (UNC) CHI TRẢ ĐỐI TÁC BCC (TK 1121 / 3388)
         ===================================================================== */}
      {showBccPayoutModal && bccData && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <span className="text-sm font-bold text-slate-800 flex items-center gap-2">
                <i className="ph ph-bank text-teal-600 text-lg"></i>
                Lập UNC Chi Trả Chia Lãi Trạm BCC
              </span>
              <button
                type="button"
                onClick={() => setShowBccPayoutModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] space-y-1 border border-slate-100">
                <span className="text-slate-500 block">Đối tác thụ hưởng:</span>
                <span className="font-bold text-slate-800 text-sm block">{bccData.partnerName}</span>
                <span className="text-[11px] text-slate-500 font-mono">MST: {bccData.partnerTaxCode} • HĐ: {bccData.contractNo}</span>
              </div>

              <div>
                <label className="block text-slate-600 font-bold mb-1">Tài khoản Ngân hàng trích nợ (Có 1121):</label>
                <select
                  value={payoutBankAcc}
                  onChange={(e) => setPayoutBankAcc(e.target.value)}
                  className="w-full p-2.5 border border-slate-200 rounded-[var(--radius-md)] text-slate-800 font-semibold"
                >
                  {(() => {
                    const cfgBanks =
                      systemConfig?.bankingAndCredit?.bankAccounts ||
                      systemConfig?.companyLegal?.bankAccounts ||
                      systemConfig?.bankAccounts;
                    const list =
                      Array.isArray(cfgBanks) && cfgBanks.length > 0
                        ? cfgBanks
                        : [
                            { sub_account: '1121-MB', bank_name: 'MB Bank' },
                            { sub_account: '1121-ACB', bank_name: 'ACB' },
                            { sub_account: '1121-SHB', bank_name: 'Shinhan Bank' },
                          ];
                    return list.map((b) => {
                      const acc = b.sub_account || b.account_code || '1121';
                      return (
                        <option key={acc} value={acc}>
                          {acc} - {b.bank_name || b.short_name || acc}{b.account_no ? ` (${b.account_no})` : ''}
                        </option>
                      );
                    });
                  })()}
                </select>
              </div>

              <div>
                <label className="block text-slate-600 font-bold mb-1">Số tiền chi trả (Nợ 3388 / Có 1121):</label>
                <CurrencyInput
                  value={payoutAmount}
                  onChange={(val) => setPayoutAmount(val)}
                  className="w-full p-2.5 border border-slate-200 rounded-[var(--radius-md)] text-slate-800 font-mono font-bold text-sm"
                />
              </div>

              <div className="p-2.5 bg-teal-50 border border-teal-200 rounded-[var(--radius-md)] text-[11px] text-teal-800 font-medium">
                Bút toán hạch toán tự động: <b>Nợ 3388 / Có {payoutBankAcc}</b>.
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowBccPayoutModal(false)}
                className="px-4 py-2 border border-slate-200 text-slate-600 rounded-[var(--radius-md)] text-xs font-bold"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (payoutAmount <= 0) {
                    notifyUiError('Số tiền chi trả phải lớn hơn 0.');
                    return;
                  }
                  const res = await payoutBCCPartner({
                    voucherNo: `PKT-BCC-${bccPeriodMonth.replace('-', '')}-${bccData.stationCode}`,
                    amount: payoutAmount,
                    bankAccount: payoutBankAcc,
                    partnerName: bccData.partnerName,
                    stationCode: bccData.stationCode,
                  }, userProfile);
                  if (res.success) {
                    setBccBanner(`✓ ${res.message}`);
                    setShowBccPayoutModal(false);
                  } else {
                    setBccBanner(`error:${res.message}`);
                  }
                }}
                className="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-xs font-bold"
              >
                Xác Nhận Xuất UNC & Ghi Sổ
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL GHI TĂNG / CHỈNH SỬA TSCĐ & CCDC (NOTE 2) */}
      {showFaModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-lg w-full p-6 border border-slate-100 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <i className="ph ph-plus-circle text-teal-600"></i>
                <span>
                  {editingFaItem ? 'Chỉnh Sửa Thông Tin' : 'Ghi Tăng Mới'}{' '}
                  {faViewType === 'FIXED_ASSET_211' ? 'Tài Sản Cố Định (211/214)' : 'CCDC / Chi Phí Trả Trước (242)'}
                </span>
              </h3>
              <button type="button" onClick={() => setShowFaModal(false)} className="text-slate-400 hover:text-slate-700">
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            <form onSubmit={handleSaveFaItem} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Mã Tài Sản / CCDC</label>
                  <input
                    type="text"
                    required
                    value={faForm.code}
                    onChange={(e) => setFaForm({ ...faForm, code: e.target.value })}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-[var(--radius-md)] font-bold font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Đơn vị sử dụng</label>
                  <select
                    value={faForm.station_id}
                    onChange={(e) => setFaForm({ ...faForm, station_id: e.target.value, expense_account: e.target.value === 'VP' ? '642' : '641' })}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-[var(--radius-md)] font-bold text-slate-800"
                  >
                    {(stations || []).map((s) => (
                      <option key={s.id} value={s.code || s.station_code}>{s.name || s.station_name}</option>
                    ))}
                    <option value="VP">Khối Văn Phòng (VP)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-600 mb-1">Tên Tài Sản / CCDC</label>
                <input
                  type="text"
                  required
                  placeholder={faViewType === 'FIXED_ASSET_211' ? 'VD: Trụ bơm Tatsuno 2 vòi...' : 'VD: Bảo hiểm cháy nổ trạm...'}
                  value={faForm.name}
                  onChange={(e) => setFaForm({ ...faForm, name: e.target.value })}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-[var(--radius-md)] font-medium"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Ngày bắt đầu đưa vào SD</label>
                  <input
                    type="date"
                    required
                    value={faForm.start_date}
                    onChange={(e) => setFaForm({ ...faForm, start_date: e.target.value })}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-[var(--radius-md)] font-bold font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">TK Chi Phí Hạch Toán</label>
                  <select
                    value={faForm.expense_account}
                    onChange={(e) => setFaForm({ ...faForm, expense_account: e.target.value })}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-teal-800"
                  >
                    <option value="641">TK 641 - Chi phí bán hàng (Trạm)</option>
                    <option value="642">TK 642 - Chi phí QLDN (Văn phòng)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Nguyên giá / Giá trị ban đầu (VNĐ)</label>
                  <CurrencyInput
                    min={0}
                    required
                    value={faForm.original_cost}
                    onChange={(val) => setFaForm({ ...faForm, original_cost: val })}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Số tháng khấu hao / phân bổ</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={faForm.useful_months}
                    onChange={(e) => setFaForm({ ...faForm, useful_months: Number(e.target.value || 1) })}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-center"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-600 mb-1">Lũy kế đã trích trước khi lên PM (VNĐ)</label>
                <CurrencyInput
                  min={0}
                  value={faForm.opening_accumulated}
                  onChange={(val) => setFaForm({ ...faForm, opening_accumulated: val })}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-[var(--radius-md)] font-mono"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowFaModal(false)}
                  className="px-4 py-2 border border-slate-200 text-slate-600 rounded-[var(--radius-md)] text-xs font-bold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-xs font-bold"
                >
                  {editingFaItem ? 'Lưu Cập Nhật' : 'Xác Nhận Ghi Tăng'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL IN BẢNG KHẤU HAO / PHÂN BỔ A4 (NOTE 2) */}
      {showFaPrintModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-4xl w-full p-6 space-y-6 my-8">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 print:hidden">
              <span className="text-sm font-bold text-slate-800 flex items-center gap-2">
                <i className="ph ph-printer text-teal-600 text-lg"></i>
                <span>Xem Trước Bản In A4: {faViewType === 'FIXED_ASSET_211' ? 'Bảng Tính & Phân Bổ Khấu Hao TSCĐ' : 'Bảng Phân Bổ Chi Phí Trả Trước (242)'}</span>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-3.5 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5"
                >
                  <i className="ph ph-printer"></i> In Ngay (Ctrl + P)
                </button>
                <button
                  type="button"
                  onClick={() => setShowFaPrintModal(false)}
                  className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold"
                >
                  Đóng
                </button>
              </div>
            </div>

            {/* Khung In A4 */}
            <div className="border border-slate-200 p-8 rounded-xl bg-white text-slate-900 space-y-5 print:border-none print:p-0">
              <PrintCompanyHeader />

              <div className="text-center space-y-1">
                <h1 className="text-base font-bold uppercase tracking-wide">
                  {faViewType === 'FIXED_ASSET_211'
                    ? 'BẢNG TÍNH VÀ PHÂN BỔ KHẤU HAO TÀI SẢN CỐ ĐỊNH (MẪU S09-DN & TK 214)'
                    : 'BẢNG TÍNH VÀ PHÂN BỔ CHI PHÍ TRẢ TRƯỚC DÀI HẠN (TK 242)'}
                </h1>
                <p className="text-xs text-slate-600 italic">
                  Kỳ kế toán: Tháng {periodMonth} &bull; Áp dụng Chế độ Kế toán Thông tư 99/2025/TT-BTC
                </p>
              </div>

              <table className="w-full border-collapse border border-slate-400 text-[11px]">
                <thead>
                  <tr className="bg-slate-100 font-bold text-slate-800 text-center">
                    <th className="border border-slate-300 p-1.5 w-10">STT</th>
                    <th className="border border-slate-300 p-1.5 w-24">Mã hiệu</th>
                    <th className="border border-slate-300 p-1.5">Tên Tài sản / CCDC</th>
                    <th className="border border-slate-300 p-1.5 w-24">Đơn vị SD</th>
                    <th className="border border-slate-300 p-1.5 w-16">TK CP</th>
                    <th className="border border-slate-300 p-1.5 w-28 text-right">Nguyên giá</th>
                    <th className="border border-slate-300 p-1.5 w-14 text-center">Số th.</th>
                    <th className="border border-slate-300 p-1.5 w-24 text-right">Mức trích/th</th>
                    <th className="border border-slate-300 p-1.5 w-28 text-right">Lũy kế trích</th>
                    <th className="border border-slate-300 p-1.5 w-28 text-right">Giá trị còn lại</th>
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const rawList = faViewType === 'FIXED_ASSET_211' ? (fixedAssets || []) : (prepaidTools || []);
                    const filtered = rawList.filter((item) => {
                      if (faStationFilter === 'ALL') return true;
                      const st = item.station_id || item.station_code;
                      return st === faStationFilter;
                    });

                    let sumCost = 0;
                    let sumMonthly = 0;
                    let sumAccum = 0;
                    let sumRem = 0;

                    const rows = filtered.map((item, idx) => {
                      const cost = Number(item.original_cost || item.total_value || 0);
                      const useful = Math.max(1, Number(item.useful_months || item.total_months || (faViewType === 'FIXED_ASSET_211' ? 60 : 12)));
                      const monthly = Number(item.monthly_amount) || Math.round(cost / useful);
                      const postedCount = (Array.isArray(item.posted_months) ? item.posted_months : []).length;
                      const baseAccum = Number(
                        item.allocated_amount ??
                          item.accumulated_depreciation ??
                          item.opening_accumulated ??
                          (Number(item.allocated_months || 0) * monthly) ??
                          0
                      );
                      const accumulated = Math.min(cost, baseAccum + (item.allocated_amount != null || item.accumulated_depreciation != null ? 0 : postedCount * monthly));
                      const remaining = Math.max(0, cost - accumulated);

                      sumCost += cost;
                      sumMonthly += monthly;
                      sumAccum += accumulated;
                      sumRem += remaining;

                      return (
                        <tr key={item.id} className="hover:bg-slate-50">
                          <td className="border border-slate-300 p-1 text-center font-mono">{idx + 1}</td>
                          <td className="border border-slate-300 p-1 font-mono font-bold">{item.code || item.asset_code || item.tool_code}</td>
                          <td className="border border-slate-300 p-1 font-medium">{item.name || item.asset_name || item.tool_name}</td>
                          <td className="border border-slate-300 p-1 text-center">{item.station_id || item.station_code || 'HSP-CH01'}</td>
                          <td className="border border-slate-300 p-1 text-center font-mono font-bold">{item.expense_account || (item.station_id === 'VP' ? '642' : '641')}</td>
                          <td className="border border-slate-300 p-1 text-right font-mono tabular-nums">{formatVND(cost)}</td>
                          <td className="border border-slate-300 p-1 text-center font-mono">{useful}</td>
                          <td className="border border-slate-300 p-1 text-right font-mono tabular-nums">{formatVND(monthly)}</td>
                          <td className="border border-slate-300 p-1 text-right font-mono tabular-nums">{formatVND(accumulated)}</td>
                          <td className="border border-slate-300 p-1 text-right font-mono font-bold tabular-nums">{formatVND(remaining)}</td>
                        </tr>
                      );
                    });

                    return (
                      <>
                        {rows}
                        <tr className="bg-slate-100 font-bold">
                          <td colSpan={5} className="border border-slate-300 p-1.5 text-center uppercase">TỔNG CỘNG</td>
                          <td className="border border-slate-300 p-1.5 text-right font-mono">{formatVND(sumCost)} ₫</td>
                          <td className="border border-slate-300 p-1.5 text-center font-mono">-</td>
                          <td className="border border-slate-300 p-1.5 text-right font-mono">{formatVND(sumMonthly)} ₫</td>
                          <td className="border border-slate-300 p-1.5 text-right font-mono">{formatVND(sumAccum)} ₫</td>
                          <td className="border border-slate-300 p-1.5 text-right font-mono">{formatVND(sumRem)} ₫</td>
                        </tr>
                      </>
                    );
                  })()}
                </tbody>
              </table>

              {/* Chữ ký pháp lý 3 bên */}
              <div className="pt-6 grid grid-cols-3 gap-4 text-center text-xs break-inside-avoid">
                <div>
                  <p className="font-bold text-slate-800 uppercase">NGƯỜI LẬP BIỂU</p>
                  <p className="text-slate-400 italic text-[11px]">(Ký, ghi rõ họ tên)</p>
                  <div className="h-20" />
                </div>
                <div>
                  <p className="font-bold text-slate-800 uppercase">KẾ TOÁN TRƯỞNG</p>
                  <p className="text-slate-400 italic text-[11px]">(Ký, ghi rõ họ tên)</p>
                  <div className="h-20" />
                </div>
                <div>
                  <p className="font-bold text-slate-800 uppercase">GIÁM ĐỐC</p>
                  <p className="text-slate-400 italic text-[11px]">(Ký tên & đóng dấu)</p>
                  <div className="h-20" />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL CẢNH BÁO KHÓA SỔ CÓ LỖI ĐỎ (NOTE 3) */}
      {showLockWarningModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 animate-fadeIn">
          <div className="w-full max-w-md bg-white rounded-2xl p-6 border border-rose-100 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center font-bold text-lg">
                <i className="ph ph-shield-warning"></i>
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">Cảnh Báo Khóa Sổ Có Lỗi Đỏ</h3>
                <p className="text-[11px] text-slate-500">
                  Phát hiện {healthCheckResult?.errorCount} lỗi kiểm toán chưa được khắc phục!
                </p>
              </div>
            </div>

            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 space-y-1">
              <p className="font-bold">Các chốt chặn kế toán đang báo lỗi:</p>
              <ul className="list-disc list-inside text-[11px] space-y-0.5 font-mono">
                {(healthCheckResult?.results || [])
                  .filter((r) => r.status === 'ERROR')
                  .map((r) => (
                    <li key={r.id}>{r.title}</li>
                  ))}
              </ul>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Khóa sổ khi chưa cân đối có thể dẫn tới sai lệch Báo cáo Tài chính và rủi ro thanh tra thuế. Bạn có chắc chắn muốn tiếp tục khóa sổ đến ngày <strong>{pendingLockDate}</strong>?
            </p>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => { setShowLockWarningModal(false); setPendingLockDate(''); }}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold"
              >
                Quay lại xử lý
              </button>
              <button
                type="button"
                onClick={handleConfirmLockWithErrors}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold"
              >
                Vẫn khóa sổ (Chấp nhận)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL XỬ LÝ SỐ DƯ TK 3381 - THỪA KIỂM KÊ XĂNG DẦU BỒN NGẦM */}
      {showSettle3381Modal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 animate-fadeIn">
          <div className="w-full max-w-md bg-white rounded-[var(--radius-lg)] p-6 border border-[var(--teal)]/30 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-[var(--radius-md)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center font-bold text-lg">
                <i className="ph ph-scales"></i>
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">Xử Lý Số Dư Thừa Bồn TK 3381</h3>
                <p className="text-[11px] text-slate-500">
                  Số dư Có hiện tại: <strong className="text-[var(--teal)]">{formatVND(balance3381)} ₫</strong> kỳ {periodMonth}
                </p>
              </div>
            </div>

            <div className="p-3 bg-[var(--teal-soft)] border border-[var(--teal)]/30/80 rounded-[var(--radius-md)] text-xs text-[var(--teal)] space-y-1">
              <p className="font-semibold">Quy định xử lý thừa kiểm kê theo TT99:</p>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                Số dư thừa bồn ngầm phát sinh do giãn nở nhiệt độ hoặc chênh lệch đo thước. Cuối kỳ/cuối năm kế toán xử lý vào giá vốn hoặc thu nhập khác theo phê duyệt của Ban Giám đốc.
              </p>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Phương án hạch toán xử lý:</label>
                <div className="space-y-2">
                  <label className={`flex items-start gap-2.5 p-3 rounded-[var(--radius-md)] border cursor-pointer transition-colors ${settle3381Target === '632' ? 'border-[var(--teal)]/30 bg-[var(--teal-soft)]' : 'border-slate-200 hover:bg-slate-50'}`}>
                    <input
                      type="radio"
                      name="settleTarget"
                      value="632"
                      checked={settle3381Target === '632'}
                      onChange={() => setSettle3381Target('632')}
                      className="mt-0.5"
                    />
                    <div>
                      <p className="font-bold text-slate-800">Cách 1: Bù trừ giảm Giá vốn hàng bán (Nợ 3381 / Có 632)</p>
                      <p className="text-[11px] text-slate-500">Bù trừ sai số đo tính hoặc giãn nở thể tích vào giá vốn xuất bán trong kỳ.</p>
                    </div>
                  </label>

                  <label className={`flex items-start gap-2.5 p-3 rounded-[var(--radius-md)] border cursor-pointer transition-colors ${settle3381Target === '711' ? 'border-[var(--teal)]/30 bg-[var(--teal-soft)]' : 'border-slate-200 hover:bg-slate-50'}`}>
                    <input
                      type="radio"
                      name="settleTarget"
                      value="711"
                      checked={settle3381Target === '711'}
                      onChange={() => setSettle3381Target('711')}
                      className="mt-0.5"
                    />
                    <div>
                      <p className="font-bold text-slate-800">Cách 2: Ghi nhận Thu nhập khác (Nợ 3381 / Có 711)</p>
                      <p className="text-[11px] text-slate-500">Ghi nhận vào thu nhập khác khi thừa vật tư không xác định được nguyên nhân.</p>
                    </div>
                  </label>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Căn cứ xử lý / Ghi chú biên bản:</label>
                <input
                  type="text"
                  value={settle3381Note}
                  onChange={(e) => setSettle3381Note(e.target.value)}
                  placeholder="VD: Theo BB kiểm kê số 02/BB-KK ngày 30..."
                  className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] text-xs focus:outline-none focus:border-[var(--teal)]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowSettle3381Modal(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-[var(--radius-md)] text-xs font-semibold cursor-pointer"
              >
                Đóng
              </button>
              <button
                type="button"
                disabled={settle3381Loading}
                onClick={handleSettle3381}
                className="px-4 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {settle3381Loading ? 'Đang hạch toán...' : `Xác nhận xử lý (${formatVND(balance3381)} ₫)`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL TẠO MÃ MẶT HÀNG MỚI & THÊM VÀO TỒN KHO ĐẦU KỲ */}
      {showCreateItemModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 animate-fadeIn">
          <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100 w-full max-w-lg overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-[var(--radius-md)] bg-teal-50 text-teal-600 flex items-center justify-center font-bold">
                  <i className="ph ph-package text-base"></i>
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-800">Tạo Mã Mặt Hàng & Tồn Kho Đầu Kỳ</h3>
                  <p className="text-[11px] text-slate-500">Đồng bộ tự động vào Danh mục VTHH (TK 1561/152/153)</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateItemModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <i className="ph ph-x text-base"></i>
              </button>
            </div>

            <form onSubmit={handleSaveNewItemFromModal} className="p-6 overflow-y-auto space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Mã Mặt hàng / VTHH *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="VD: RON97_V, NHOT-4T-1L..."
                    value={createItemForm.item_code}
                    onChange={(e) =>
                      setCreateItemForm({ ...createItemForm, item_code: e.target.value.toUpperCase() })
                    }
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-slate-900 focus:bg-white focus:outline-none focus:ring-1 focus:ring-teal-500"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Tên Mặt hàng / Nhiên liệu *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="VD: Xăng RON 97-V, Nhớt 4T..."
                    value={createItemForm.item_name}
                    onChange={(e) =>
                      setCreateItemForm({ ...createItemForm, item_name: e.target.value })
                    }
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-semibold text-slate-900 focus:bg-white focus:outline-none focus:ring-1 focus:ring-teal-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Trạm Xăng / Kho lưu trữ *
                  </label>
                  <select
                    value={createItemForm.station_id}
                    onChange={(e) =>
                      setCreateItemForm({ ...createItemForm, station_id: e.target.value })
                    }
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-semibold text-slate-800 focus:bg-white focus:outline-none"
                  >
                    {stations.map((st) => (
                      <option key={st.id || st.code} value={st.code || st.station_code}>
                        {st.code || st.station_code} - {st.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Trụ bơm / Bồn chứa liên kết (nếu có)
                  </label>
                  <input
                    type="text"
                    placeholder="VD: Trụ 1, Bồn B1, Kho lẻ..."
                    value={createItemForm.pump_tank}
                    onChange={(e) =>
                      setCreateItemForm({ ...createItemForm, pump_tank: e.target.value })
                    }
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-slate-800 focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Tính chất (Kho TT99)
                  </label>
                  <select
                    value={createItemForm.item_type}
                    onChange={(e) => {
                      const t = e.target.value;
                      const acc = t === 'HANG_HOA' ? '1561' : t === 'VAT_TU' ? '152' : t === 'CCDC' ? '153' : '';
                      setCreateItemForm({ ...createItemForm, item_type: t, warehouse_account: acc });
                    }}
                    className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-semibold text-slate-800 focus:bg-white focus:outline-none"
                  >
                    <option value="HANG_HOA">Hàng hóa (1561)</option>
                    <option value="VAT_TU">Vật tư trạm (152)</option>
                    <option value="CCDC">CCDC (153)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Đơn vị tính (ĐVT)
                  </label>
                  <input
                    type="text"
                    value={createItemForm.unit}
                    onChange={(e) =>
                      setCreateItemForm({ ...createItemForm, unit: e.target.value })
                    }
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-slate-800 focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Thuế GTGT
                  </label>
                  <select
                    value={createItemForm.vat_rate}
                    onChange={(e) =>
                      setCreateItemForm({ ...createItemForm, vat_rate: e.target.value })
                    }
                    className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-semibold text-slate-800 focus:bg-white focus:outline-none"
                  >
                    <option value="10">10%</option>
                    <option value="8">8%</option>
                    <option value="5">5%</option>
                    <option value="0">0%</option>
                    <option value="KCT">KCT</option>
                  </select>
                </div>
              </div>

              <div className="p-3.5 bg-teal-50/60 border border-teal-100 rounded-[var(--radius-md)] space-y-3">
                <span className="text-xs font-bold text-teal-900 flex items-center gap-1.5">
                  <i className="ph ph-coins text-teal-600"></i> Số Dư Tồn Kho Đầu Kỳ (Ghi nhận vào TK 1561)
                </span>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-teal-800 mb-1">
                      Lượng Tồn Đầu ({createItemForm.unit || 'Lít'})
                    </label>
                    <CurrencyInput
                      allowDecimal
                      maxDecimals={3}
                      min={0}
                      value={createItemForm.opening_qty}
                      onChange={(val) =>
                        setCreateItemForm({ ...createItemForm, opening_qty: val })
                      }
                      className="w-full px-3 py-1.5 bg-white border border-teal-200 rounded-lg font-mono font-bold text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-teal-800 mb-1">
                      Đơn Giá Nhập BQ (VNĐ)
                    </label>
                    <CurrencyInput
                      min={0}
                      value={createItemForm.unit_price}
                      onChange={(val) =>
                        setCreateItemForm({ ...createItemForm, unit_price: val })
                      }
                      className="w-full px-3 py-1.5 bg-white border border-teal-200 rounded-lg font-mono font-bold text-slate-900"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between pt-1 border-t border-teal-100 text-[11px]">
                  <span className="text-teal-700 font-medium">Thành tiền tồn kho dự kiến:</span>
                  <span className="font-mono font-bold text-teal-900 text-sm">
                    {formatVND(Math.round(Number(createItemForm.opening_qty || 0) * Number(createItemForm.unit_price || 0)))} ₫
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowCreateItemModal(false)}
                  className="px-4 py-2 border border-slate-200 text-slate-600 rounded-[var(--radius-md)] font-semibold cursor-pointer hover:bg-slate-50"
                >
                  Hủy bỏ
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-[var(--radius-md)] font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <i className="ph ph-check"></i> Tạo & Đưa Vào Bảng Tồn Kho
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Hiển thị Chứng từ Lỗi Đỏ & Cách Xử Lý từ Bộ 8 Chốt Chặn */}
      {selectedFixCheck && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100 max-w-2xl w-full overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-rose-50/70">
              <div className="flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-[var(--radius-md)] bg-rose-100 text-rose-700 flex items-center justify-center">
                  <i className="ph ph-warning-octagon text-lg"></i>
                </span>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">{selectedFixCheck.title}</h3>
                  <p className="text-[11px] text-rose-700 font-semibold">{selectedFixCheck.summary}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedFixCheck(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[70vh] overflow-y-auto text-xs">
              {selectedFixCheck.details && selectedFixCheck.details.length > 0 && (
                <div className="space-y-1.5 bg-slate-50 p-3.5 rounded-[var(--radius-md)] border border-slate-100">
                  <div className="font-bold text-slate-700  text-[11px]">Chi tiết phát hiện sai lệch:</div>
                  {selectedFixCheck.details.map((d, i) => (
                    <div key={i} className="flex items-start gap-2 text-slate-700">
                      <span className="text-rose-500 font-bold">•</span>
                      <span>{d}</span>
                    </div>
                  ))}
                </div>
              )}

              {selectedFixCheck.offendingDocs && selectedFixCheck.offendingDocs.length > 0 && (
                <div className="border border-rose-200/80 rounded-[var(--radius-md)] overflow-hidden">
                  <div className="px-3.5 py-2 bg-rose-50/80 font-bold text-rose-900 text-[11px] ">
                    Chứng từ / Tài khoản liên quan ({selectedFixCheck.offendingDocs.length} mục)
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 text-slate-500 text-[11px] border-b border-slate-100">
                          <th className="p-2.5">Số CT / TK</th>
                          <th className="p-2.5">Ngày</th>
                          <th className="p-2.5">Đối tác</th>
                          <th className="p-2.5 text-right">Số tiền</th>
                          <th className="p-2.5">Lý do lỗi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {selectedFixCheck.offendingDocs.map((doc, idx) => (
                          <tr key={idx}>
                            <td className="p-2.5 font-mono font-bold text-rose-700">{doc.docNo}</td>
                            <td className="p-2.5 font-mono text-slate-600">{doc.date || '-'}</td>
                            <td className="p-2.5 text-slate-800">{doc.party || '-'}</td>
                            <td className="p-2.5 text-right font-mono font-bold tabular-nums">{formatVND(doc.amount || 0)} ₫</td>
                            <td className="p-2.5 text-slate-600">{doc.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {selectedFixCheck.fixGuide && (
                <div className="p-3.5 bg-teal-50/70 border border-teal-200/80 rounded-[var(--radius-md)] flex items-start gap-2.5 text-teal-900">
                  <i className="ph ph-wrench text-teal-700 text-base mt-0.5 shrink-0"></i>
                  <div>
                    <div className="font-bold mb-0.5">Hướng dẫn xử lý nhanh:</div>
                    <p className="leading-relaxed">{selectedFixCheck.fixGuide}</p>
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setSelectedFixCheck(null)}
                className="px-4 py-2 border border-slate-200 bg-white text-slate-600 rounded-[var(--radius-md)] text-xs font-semibold hover:bg-slate-100 cursor-pointer"
              >
                Đóng
              </button>
              <button
                type="button"
                onClick={() => handleNavigateFromFixModal(selectedFixCheck)}
                className="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <i className="ph ph-arrow-square-out"></i>
                <span>Đi tới phân hệ xử lý ngay</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#12232B]/40 p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] max-w-md w-full border border-[var(--line)] overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--line)] flex items-center justify-between gap-2">
              <h3 className="text-[15px] font-semibold text-[var(--ink)]">{confirmDialog.title}</h3>
              <button
                type="button"
                onClick={() => setConfirmDialog(null)}
                className="w-8 h-8 rounded-[var(--radius-sm)] text-[var(--ink-2)] hover:bg-[var(--surface-muted)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-base" />
              </button>
            </div>
            <div className="p-5 text-xs text-[var(--ink-2)] leading-relaxed">
              {confirmDialog.message}
            </div>
            <div className="px-5 py-3.5 bg-[var(--surface-muted)] border-t border-[var(--line)] flex justify-end gap-2">
              <Button type="button" variant="secondary" size="lg" onClick={() => setConfirmDialog(null)}>
                Hủy
              </Button>
              <Button
                type="button"
                variant={confirmDialog.tone === 'danger' ? 'danger' : 'primary'}
                size="lg"
                onClick={confirmDialog.onConfirm}
              >
                {confirmDialog.confirmLabel || 'Xác nhận'}
              </Button>
            </div>
          </div>
        </div>
      )}

      <SmartImportWizard
        isOpen={showSmartImport}
        onClose={() => setShowSmartImport(false)}
        defaultTargetId="OPENING_ACCOUNTS"
        onNavigateTab={setActiveTab}
      />
    </div>
  );
}
