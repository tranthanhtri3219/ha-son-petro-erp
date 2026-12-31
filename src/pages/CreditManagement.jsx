import React, { useState, useMemo } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { getTodayVN, getCurrentMonthVN, formatDateVN } from '../utils/vnDate';
import CurrencyInput from '../components/CurrencyInput';
import {
  Badge,
  Button,
  DataTableShell,
  EmptyState,
  FieldInput,
  SortArrow,
} from '../components/ui/IndustrialUI';
import { computePartnerBalances } from '../utils/periodBalanceEngine';
import { filterByStationScope, getAllowedStations } from '../utils/appSafetyGuards';
import { formatMaskedField } from '../utils/piiMasking';
import SupplierDebtTab from '../components/SupplierDebtTab';
import QuickFuelPickupModal from '../components/QuickFuelPickupModal';
import { normalizeTaxCodeDisplay, isValidTaxCodeForPartnerCode } from '../utils/partnerCodeNormalizer';
import { updatePartnerShortInfoRemote } from '../services/accountingPersistenceService';
import { updateB2bCustomerContractRemote } from '../services/b2bCreditService';
import { isContractB2BCustomer } from '../utils/gdtAutoClassifyEngine';

const FUEL_SHORT = {
  RON95_III: 'Xăng E10 RON 95-III',
  RON95_V: 'Xăng E10 RON 95-V',
  E5_RON92: 'Xăng E5 RON 92',
  DO_005S: 'Dầu DO 0,05S',
  DO_0001S: 'Dầu DO 0,001S-V',
  'DO-0001S': 'Dầu DO 0,001S-V',
};

const formatMoney = (num) => {
  if (num === null || num === undefined || Number.isNaN(Number(num))) return 'Chưa có dữ liệu';
  return `${Math.round(Number(num)).toLocaleString('vi-VN')} ₫`;
};

const formatMoneyNum = (num) => Math.round(Number(num || 0)).toLocaleString('vi-VN');

const formatLiters = (num) =>
  Number(num || 0).toLocaleString('vi-VN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });

const formatPercent = (num) => {
  if (num === null || num === undefined || Number.isNaN(Number(num))) return '—';
  return `${Math.round(Number(num))}%`;
};

export default function CreditManagement({ searchQuery = '' }) {
  const { userProfile } = useAuth();
  const {
    creditCustomers = [],
    creditTransactions = [],
    stations = [],
    openingBalances,
    allJournalEntries = [],
    currentRetailPrices = {},
    createCreditCustomer,
    deleteCreditCustomer,
    restoreCreditCustomer,
    recordCreditTransaction,
    importDailyExcelReport,
    toggleCustomerLock,
    checkCreditEligibility,
    systemConfig,
    calculateB2BVolumeDiscounts,
    postB2BVolumeDiscount,
    partners = [],
    setPartners,
    offsetPartnerDebt,
    logAuditEvent,
    refreshStationInfrastructure,
  } = useData();

  const roleCode = String(userProfile?.role_code || 'GUEST').toUpperCase();
  const canManageLimit = ['DIRECTOR', 'ACCOUNTANT'].includes(roleCode);
  const canViewSupplierDebt = canManageLimit;
  const canCreateCustomer = canManageLimit || roleCode === 'SALES';
  const canCollectDebt = roleCode !== 'STATION_MGR';

  const allowedStations = useMemo(
    () => getAllowedStations(userProfile, stations),
    [userProfile, stations]
  );

  const [subTab, setSubTab] = useState('CONTRACTS'); // CONTRACTS | SUPPLIERS_331 | CUSTOMER_LEDGER | RECONCILIATION_PRINT | VOLUME_DISCOUNT_5211 | PARTNERS
  const [supplierPayTrigger, setSupplierPayTrigger] = useState(0);
  const [localSearch, setLocalSearch] = useState('');
  const [stationFilter, setStationFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [contractTierFilter, setContractTierFilter] = useState('ALL'); // ALL | CONTRACT | WALKIN
  const [togglingContractId, setTogglingContractId] = useState(null);
  const [sortConfig, setSortConfig] = useState({ key: 'debt_ratio', dir: 'desc' });
  const [selectedLedgerCustId, setSelectedLedgerCustId] = useState(
    () => creditCustomers[0]?.id || ''
  );

  const [notice, setNotice] = useState({ tone: '', text: '' });
  const [showAddCustomerModal, setShowAddCustomerModal] = useState(false);
  const [showQuickPickupModal, setShowQuickPickupModal] = useState(false);
  const [txModalCustomer, setTxModalCustomer] = useState(null);
  const [txMode, setTxMode] = useState('PAYMENT');
  const [txError, setTxError] = useState('');
  const [exceptionOverride, setExceptionOverride] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleteInUse, setDeleteInUse] = useState(false);

  // Partners 131/331 sub-tab states
  const [partnerRoleFilter, setPartnerRoleFilter] = useState('ALL');
  const [partnerSearch, setPartnerSearch] = useState('');
  const [editingPartner, setEditingPartner] = useState(null);
  const [editCode, setEditCode] = useState('');
  const [editShortName, setEditShortName] = useState('');
  const [offsetModalPartner, setOffsetModalPartner] = useState(null);
  const [offsetAmount, setOffsetAmount] = useState('');
  const [offsetDate, setOffsetDate] = useState(getTodayVN());
  const [offsetNote, setOffsetNote] = useState('');
  const [revealedPiiIds, setRevealedPiiIds] = useState({});

  // Discount 5211 sub-tab states
  const [discountMonth, setDiscountMonth] = useState(() => getCurrentMonthVN());
  const [discountConfirmRow, setDiscountConfirmRow] = useState(null);

  const showNotice = (tone, text) => {
    setNotice({ tone, text: String(text || '').replace(/!+$/g, '') });
    setTimeout(() => setNotice({ tone: '', text: '' }), 5500);
  };

  const creditTiers = useMemo(
    () => ({
      warnPct: Number(systemConfig?.bankingAndCredit?.creditTiers?.tier1_warn_pct || 75),
      criticalPct: Number(systemConfig?.bankingAndCredit?.creditTiers?.tier2_critical_pct || 95),
      blockPct: Number(systemConfig?.bankingAndCredit?.creditTiers?.tier3_block_pct || 100),
    }),
    [systemConfig]
  );

  const discountResults = useMemo(() => {
    if (typeof calculateB2BVolumeDiscounts === 'function') {
      return calculateB2BVolumeDiscounts(discountMonth);
    }
    return [];
  }, [calculateB2BVolumeDiscounts, discountMonth]);

  const [custForm, setCustForm] = useState({
    customer_code: '',
    company_name: '',
    tax_code: '',
    address: '',
    contact_person: '',
    phone_number: '',
    station_id: '',
    opening_debt: 0,
    credit_limit: 50000000,
    credit_limit_liters: 2500,
    payment_term_days: 15,
    allowed_plates: '',
  });

  const [txForm, setTxForm] = useState({
    station_id: userProfile?.station_id || '',
    seller_name: userProfile?.full_name || '',
    receiver_name: '',
    fuel_type: 'DO_005S',
    volume_liters: 100,
    unit_price: currentRetailPrices.DO_005S || 0,
    exact_invoice_amount: '',
    amount: 0,
    vehicle_plate: '',
    voucher_code: '',
    invoice_code: '',
    paid_at_station: true,
    tx_date: getTodayVN(),
    note: '',
  });

  const [excelImportForm, setExcelImportForm] = useState({
    station_id: userProfile?.station_id || '',
    file_name: '',
    report_date: getTodayVN(),
    seller_name: userProfile?.full_name || '',
    ron95_sold_liters: 0,
    do_sold_liters: 0,
    total_revenue: 0,
    credit_amount: 0,
    customer_id: '',
    vehicle_plate: '',
    customer_bank_transfer: 0,
    bank_deposited: 0,
  });

  // Fail-closed danh sách khách hàng theo trạm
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

  const normalizeTaxKey = (raw) => String(raw || '').trim().replace(/[\s.-]+/g, '').toUpperCase();
  const normalizeTextKey = (raw) => String(raw || '').trim().replace(/\s+/g, ' ').toLowerCase();

  // 100% số dư công nợ 131 & 331 đã ghi sổ (POSTED từ periodBalanceEngine + số dư đầu kỳ, ưu tiên khớp theo MST duy nhất)
  const partnerBalances131 = useMemo(() => {
    const combinedPartners = [
      ...(Array.isArray(partners) ? partners : []),
      ...(Array.isArray(creditCustomers) ? creditCustomers : []).map((c) => ({
        id: c.id,
        partner_id: c.id,
        partner_code: c.customer_code,
        customer_code: c.customer_code,
        tax_code: c.tax_code,
        name: c.company_name,
        role: 'CUSTOMER',
      })),
    ];
    return computePartnerBalances(
      '2000-01-01',
      '2099-12-31',
      openingBalances,
      allJournalEntries,
      combinedPartners
    );
  }, [openingBalances, allJournalEntries, partners, creditCustomers]);

  const debtRows = useMemo(() => {
    const todayMs = Date.parse(`${getTodayVN()}T00:00:00+07:00`);
    const ledgerRows = Array.isArray(partnerBalances131?.rows)
      ? partnerBalances131.rows
      : Object.values(partnerBalances131 || {});
    const postedEntries = (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter(
      (e) =>
        e &&
        !e.is_cancelled &&
        String(e.doc_status || 'POSTED').toUpperCase() === 'POSTED' &&
        (String(e.debit_account || '').startsWith('131') ||
          String(e.credit_account || '').startsWith('131'))
    );

    return scopedCustomers.map((cust) => {
      const isRetail = Boolean(cust.is_retail_pool || cust.customer_code === 'KH-LE');
      const custTax = normalizeTaxKey(cust.tax_code);
      const custCode = String(cust.customer_code || '').trim().toUpperCase();
      const custName = normalizeTextKey(cust.company_name);
      const matched131 = ledgerRows.find((r) => {
        const rTax = normalizeTaxKey(r.tax_code);
        if (custTax.length >= 9 && rTax.length >= 9 && rTax === custTax) return true;
        if (custCode && String(r.partner_code || '').trim().toUpperCase() === custCode) return true;
        if (String(r.partner_id || r.id || '') === String(cust.id || '')) return true;
        if (custName && normalizeTextKey(r.name) === custName) return true;
        return false;
      });

      const has131LedgerRecord = Boolean(
        matched131 &&
          (matched131.ar_open_debit ||
            matched131.ar_open_credit ||
            matched131.ar_period_debit ||
            matched131.ar_period_credit)
      );

      let debtBalance = null;
      let prepaidBalance = 0;
      let netBalance = null;
      if (has131LedgerRecord) {
        const closeDebit = Number(matched131.ar_close_debit ?? matched131.ar_closing_debit ?? 0);
        const closeCredit = Number(matched131.ar_close_credit ?? matched131.ar_closing_credit ?? 0);
        netBalance = Math.round(closeDebit - closeCredit);
        debtBalance = Math.max(0, netBalance);
        prepaidBalance = Math.max(0, -netBalance);
      } else if (
        cust.current_debt !== undefined &&
        cust.current_debt !== null &&
        Number.isFinite(Number(cust.current_debt))
      ) {
        const rawCur = Math.round(Number(cust.current_debt));
        netBalance = rawCur;
        debtBalance = Math.max(0, rawCur);
        prepaidBalance = Math.max(0, -rawCur);
      } else if (isRetail) {
        netBalance = 0;
        debtBalance = 0;
      }

      const creditLimit = Number(cust.credit_limit || 0);
      const hasLimit = creditLimit > 0;
      const usagePct =
        !isRetail && hasLimit && debtBalance !== null
          ? Math.max(0, Math.round((debtBalance / creditLimit) * 100))
          : isRetail
          ? 0
          : null;

      // Tuổi nợ từ hóa đơn/chứng từ 131 chưa thu
      const unpaidPickups = Array.isArray(cust.unpaid_invoices) ? cust.unpaid_invoices : [];
      const oldestUnpaidDate =
        unpaidPickups[0]?.tx_date ||
        postedEntries
          .filter(
            (e) =>
              String(e.debit_account || '').startsWith('131') &&
              (String(e.partner_id || '') === String(cust.id) ||
                String(e.partner_id || '') === String(cust.customer_code) ||
                String(e.partner_name || '') === String(cust.company_name))
          )
          .map((e) => e.entry_date)
          .sort()[0] ||
        null;

      const termDays = Number(cust.payment_term_days || 15);
      let debtAgeText = 'Chưa có dữ liệu';
      let isOverdue = Boolean(cust.has_overdue_invoice);
      let overdueDays = 0;

      if (debtBalance === 0) {
        debtAgeText = prepaidBalance > 0 ? 'Trả trước' : 'Trong hạn';
        isOverdue = false;
      } else if (debtBalance !== null && oldestUnpaidDate) {
        const refMs = Date.parse(`${String(oldestUnpaidDate).slice(0, 10)}T00:00:00+07:00`);
        if (!Number.isNaN(refMs)) {
          const daysOld = Math.max(0, Math.floor((todayMs - refMs) / 86400000));
          if (daysOld > termDays) {
            overdueDays = daysOld - termDays;
            isOverdue = true;
            debtAgeText = `Quá hạn ${overdueDays} ngày`;
          } else {
            debtAgeText = `${daysOld} ngày`;
          }
        }
      }

      const isOverLimit =
        !isRetail &&
        (Boolean(cust.is_locked) ||
          (hasLimit && debtBalance !== null && debtBalance > creditLimit) ||
          (usagePct !== null && usagePct > 100));

      let statusLabel = 'Trong hạn';
      let statusTone = 'ok';
      if (isOverLimit) {
        statusLabel = 'Vượt hạn mức';
        statusTone = 'flame';
      } else if (isOverdue) {
        statusLabel = 'Quá hạn';
        statusTone = 'flame';
      } else if (usagePct !== null && usagePct >= creditTiers.warnPct) {
        statusLabel = 'Sắp đến hạn';
        statusTone = 'fuel';
      } else if (prepaidBalance > 0) {
        statusLabel = 'Trả trước (Dư Có)';
        statusTone = 'teal';
      }

      let barColor = 'bg-[var(--teal)]';
      if (isOverLimit || (usagePct !== null && usagePct > 95)) {
        barColor = 'bg-[var(--flame)]';
      } else if (usagePct !== null && usagePct >= 75) {
        barColor = 'bg-[var(--fuel)]';
      }

      return {
        ...cust,
        isRetail,
        debtBalance,
        prepaidBalance,
        netBalance,
        hasLimit,
        usagePct,
        debtAgeText,
        isOverdue,
        isOverLimit,
        statusLabel,
        statusTone,
        barColor,
      };
    });
  }, [scopedCustomers, partnerBalances131, allJournalEntries, creditTiers]);

  const filteredRows = useMemo(() => {
    const q = (searchQuery || localSearch).trim().toLowerCase();
    const list = debtRows.filter((row) => {
      if (statusFilter === 'ARCHIVED') {
        if (row.is_active !== false) return false;
      } else {
        if (row.is_active === false) return false;
        if (statusFilter === 'OVER_LIMIT' && !row.isOverLimit) return false;
        if (statusFilter === 'OVERDUE' && !row.isOverdue) return false;
        if (statusFilter === 'WARNING' && row.statusLabel !== 'Sắp đến hạn') return false;
        if (statusFilter === 'PREPAID' && !(row.prepaidBalance > 0)) return false;
        if (statusFilter === 'IN_TERM' && row.statusLabel !== 'Trong hạn') return false;
      }

      if (stationFilter !== 'ALL') {
        if (stationFilter === 'SYSTEM' && !row.isRetail) return false;
        if (stationFilter !== 'SYSTEM' && String(row.station_id) !== String(stationFilter)) return false;
      }

      if (contractTierFilter === 'CONTRACT') {
        if (row.isRetail || !isContractB2BCustomer(row)) return false;
      } else if (contractTierFilter === 'WALKIN') {
        if (row.isRetail || isContractB2BCustomer(row)) return false;
      }

      if (q) {
        const hay = [row.company_name, row.customer_code, row.tax_code, row.allowed_plates]
          .map((v) => String(v || '').toLowerCase())
          .join(' ');
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const dirMul = sortConfig.dir === 'desc' ? -1 : 1;
    return [...list].sort((a, b) => {
      if (sortConfig.key === 'debt') {
        const aVal = a.netBalance ?? a.debtBalance ?? -1e15;
        const bVal = b.netBalance ?? b.debtBalance ?? -1e15;
        return (aVal - bVal) * dirMul;
      }
      if (sortConfig.key === 'credit_limit') {
        return (Number(a.credit_limit || 0) - Number(b.credit_limit || 0)) * dirMul;
      }
      if (sortConfig.key === 'company_name') {
        return String(a.company_name || '').localeCompare(String(b.company_name || '')) * dirMul;
      }
      return ((a.usagePct ?? -1) - (b.usagePct ?? -1)) * dirMul;
    });
  }, [debtRows, searchQuery, localSearch, statusFilter, stationFilter, contractTierFilter, sortConfig]);

  const handleToggleContractCustomer = async (row) => {
    if (!canManageLimit || row.isRetail || togglingContractId) return;
    const currentlyContract = isContractB2BCustomer(row);
    if (currentlyContract && Number(row.credit_limit || 0) > 0) {
      const ok = window.confirm(
        `Chuyển "${row.company_name}" sang nhóm Công ty vãng lai (xóa Số hợp đồng & đưa hạn mức về 0)? Các hóa đơn bán ra sau này sẽ tự gom sổ 131 vào KHACH_LE.`
      );
      if (!ok) return;
    }
    setTogglingContractId(row.id);
    try {
      const nextContractNo = currentlyContract
        ? null
        : row.contract_no || `HD-${row.customer_code || 'B2B'}`;
      const nextCreditLimit = currentlyContract ? 0 : undefined;
      await updateB2bCustomerContractRemote({
        companyId: userProfile?.company_id,
        customerId: row.id,
        contractNo: nextContractNo,
        creditLimit: nextCreditLimit,
      });
      await refreshStationInfrastructure?.(userProfile?.company_id);
      showNotice(
        'ok',
        currentlyContract
          ? `Đã chuyển "${row.company_name}" sang Công ty vãng lai (HĐ bán ra sẽ gom vào KHACH_LE).`
          : `Đã đánh dấu "${row.company_name}" là Khách ký Hợp đồng B2B (${nextContractNo}) — sẽ treo 131 riêng.`
      );
    } catch (err) {
      showNotice('flame', err?.message || 'Không thể cập nhật trạng thái hợp đồng B2B.');
    } finally {
      setTogglingContractId(null);
    }
  };

  const toggleSort = (key) => {
    setSortConfig((prev) => ({
      key,
      dir: prev.key === key && prev.dir === 'desc' ? 'asc' : 'desc',
    }));
  };

  const summary = useMemo(() => {
    const activeB2b = debtRows.filter((r) => !r.isRetail && r.is_active !== false);
    const hasLimitData = activeB2b.some((r) => r.hasLimit);
    const hasDebtData = activeB2b.some((r) => r.debtBalance !== null);
    const totalLimit = hasLimitData
      ? activeB2b.reduce((s, r) => s + Number(r.credit_limit || 0), 0)
      : null;
    const totalDebt = hasDebtData
      ? activeB2b.reduce((s, r) => s + Number(r.debtBalance || 0), 0)
      : null;
    const prepaidRows = activeB2b.filter((r) => Number(r.prepaidBalance || 0) > 0);
    const totalPrepaid = prepaidRows.reduce((s, r) => s + Number(r.prepaidBalance || 0), 0);
    const overdueRows = activeB2b.filter((r) => r.isOverdue);
    const overdueDebt = hasDebtData
      ? overdueRows.reduce((s, r) => s + Number(r.debtBalance || 0), 0)
      : null;

    return {
      totalLimit,
      totalDebt,
      totalPrepaid,
      prepaidCount: prepaidRows.length,
      overdueDebt,
      overdueCount: overdueRows.length,
      activeB2bCount: activeB2b.length,
      lockedCount: activeB2b.filter((r) => r.isOverLimit).length,
    };
  }, [debtRows]);

  const activeLedgerCustomer = useMemo(() => {
    return (
      scopedCustomers.find((c) => String(c.id) === String(selectedLedgerCustId)) ||
      scopedCustomers[0] ||
      null
    );
  }, [scopedCustomers, selectedLedgerCustId]);

  const activeLedgerOpening = useMemo(() => {
    if (!activeLedgerCustomer) return 0;
    const ledgerRows = Array.isArray(partnerBalances131?.rows)
      ? partnerBalances131.rows
      : Object.values(partnerBalances131 || {});
    const custTax = normalizeTaxKey(activeLedgerCustomer.tax_code);
    const custCode = String(activeLedgerCustomer.customer_code || '').trim().toUpperCase();
    const custName = normalizeTextKey(activeLedgerCustomer.company_name);
    const matched = ledgerRows.find((r) => {
      const rTax = normalizeTaxKey(r.tax_code);
      if (custTax.length >= 9 && rTax.length >= 9 && rTax === custTax) return true;
      if (custCode && String(r.partner_code || '').trim().toUpperCase() === custCode) return true;
      if (String(r.partner_id || r.id || '') === String(activeLedgerCustomer.partner_id || activeLedgerCustomer.id || '')) return true;
      if (custName && normalizeTextKey(r.name) === custName) return true;
      return false;
    });
    if (matched) {
      return Math.round(Number(matched.ar_open_debit || 0) - Number(matched.ar_open_credit || 0));
    }
    return Number(activeLedgerCustomer.opening_debt ?? activeLedgerCustomer.opening_balance ?? 0);
  }, [activeLedgerCustomer, partnerBalances131]);

  const customerLedgerRows = useMemo(() => {
    if (!activeLedgerCustomer) return [];
    const custTax = normalizeTaxKey(activeLedgerCustomer.tax_code);
    const custCode = String(activeLedgerCustomer.customer_code || '').trim().toUpperCase();
    const custName = normalizeTextKey(activeLedgerCustomer.company_name);
    const matchedPartnerIds = new Set(
      [activeLedgerCustomer.id, activeLedgerCustomer.partner_id]
        .filter(Boolean)
        .map(String)
    );
    (Array.isArray(partners) ? partners : []).forEach((p) => {
      if (!p) return;
      const pTax = normalizeTaxKey(p.tax_code);
      const pCode = String(p.partner_code || '').trim().toUpperCase();
      const pName = normalizeTextKey(p.partner_name || p.company_name || p.full_name);
      if (
        (custTax.length >= 9 && pTax === custTax) ||
        (custCode && pCode === custCode) ||
        (custName && pName === custName)
      ) {
        if (p.id) matchedPartnerIds.add(String(p.id));
      }
    });

    // 1. Lấy toàn bộ bút toán Sổ cái TK 131 đã ghi sổ (gồm HDB hóa đơn + BC/PT thu tiền sao kê NH)
    const groupedByVoucher = new Map();
    const coveredVoucherIds = new Set();
    (Array.isArray(allJournalEntries) ? allJournalEntries : []).forEach((e, idx) => {
      if (!e || e.is_cancelled) return;
      if (String(e.doc_status || 'POSTED').toUpperCase() !== 'POSTED') return;
      const isDr131 = String(e.debit_account || '').startsWith('131');
      const isCr131 = String(e.credit_account || '').startsWith('131');
      if (!isDr131 && !isCr131) return;

      const ePid = e.partner_id ? String(e.partner_id) : '';
      const eCode = String(e.partner_code || '').trim().toUpperCase();
      const eTax = normalizeTaxKey(e.partner_tax_code || e.tax_code);
      const eName = normalizeTextKey(e.partner_name);
      const isMatch =
        (ePid && matchedPartnerIds.has(ePid)) ||
        (custTax.length >= 9 && eTax === custTax) ||
        (custCode && eCode === custCode) ||
        (custName && eName === custName);
      if (!isMatch) return;

      const amt = Number(e.amount || 0);
      if (amt === 0) return;
      if (e.voucher_id) coveredVoucherIds.add(String(e.voucher_id));

      const groupKey = e.voucher_id
        ? `V:${e.voucher_id}`
        : e.voucher_no
        ? `NO:${e.entry_date}:${e.voucher_no}`
        : `JE:${e.id || idx}`;
      const existing = groupedByVoucher.get(groupKey);
      const drInc = isDr131 ? amt : 0;
      const crDec = isCr131 ? amt : 0;
      const contraAcc = isDr131 ? e.credit_account : e.debit_account;

      if (!existing) {
        groupedByVoucher.set(groupKey, {
          id: groupKey,
          tx_date: String(e.entry_date || '').slice(0, 10),
          voucher_no: e.voucher_no || '',
          receiver_name: e.description || (isDr131 ? 'Hóa đơn bán hàng' : 'Thanh toán công nợ'),
          vehicle_plate: e.voucher_no || '-',
          tx_type: isDr131 ? 'INVOICE_131' : 'PAYMENT',
          contra_accounts: [contraAcc].filter(Boolean),
          volume_liters: Number(e.volume_liters || 0),
          unit_price: Number(e.unit_price || 0),
          increase: drInc,
          decrease: crDec,
          sortKey: `${String(e.entry_date || '').slice(0, 10)}_${e.voucher_no || e.id || idx}`,
        });
      } else {
        existing.increase += drInc;
        existing.decrease += crDec;
        if (contraAcc && !existing.contra_accounts.includes(contraAcc)) {
          existing.contra_accounts.push(contraAcc);
        }
        // Ưu tiên diễn giải dòng 5111 chính thay vì dòng thuế GTGT 33311
        if (String(e.credit_account || '').startsWith('511') && e.description) {
          existing.receiver_name = e.description;
        }
      }
    });

    // 2. Bổ sung các phiếu lấy hàng / thu nợ trực tiếp chưa có bút toán voucher_id trên Sổ cái
    const extraOps = (creditTransactions || [])
      .filter((t) => {
        const matchCust = String(t.customer_id ?? t.b2b_customer_id ?? '') === String(activeLedgerCustomer.id);
        if (!matchCust) return false;
        if (t.voucher_id && coveredVoucherIds.has(String(t.voucher_id))) return false;
        return groupedByVoucher.size === 0 || !t.voucher_id;
      })
      .map((tx) => ({
        ...tx,
        increase: tx.tx_type === 'FUEL_PICKUP' || tx.tx_type === 'CREDIT_SALE' ? Number(tx.amount || 0) : 0,
        decrease: tx.tx_type === 'PAYMENT' ? Number(tx.amount || 0) : 0,
        sortKey: `${String(tx.tx_date || '').slice(0, 10)}_Z_${tx.id}`,
      }));

    const combined = [...Array.from(groupedByVoucher.values()), ...extraOps].sort((a, b) =>
      String(a.sortKey || '').localeCompare(String(b.sortKey || ''))
    );

    let runningBalance = activeLedgerOpening;
    return combined.map((row) => {
      runningBalance = Math.round(runningBalance + Number(row.increase || 0) - Number(row.decrease || 0));
      return { ...row, runningBalance };
    });
  }, [activeLedgerCustomer, activeLedgerOpening, allJournalEntries, creditTransactions, partners]);

  const openTxModal = (cust, mode) => {
    if (mode === 'PAYMENT' && roleCode === 'STATION_MGR') {
      showNotice(
        'flame',
        'Cửa hàng trưởng chỉ ghi nhận phiếu xuất nhiên liệu. Thu hồi công nợ thuộc Kế toán hoặc Ban Giám đốc.'
      );
      return;
    }
    setTxError('');
    setTxModalCustomer(cust);
    setTxMode(mode);
    setExceptionOverride(false);
    const firstPlate = (cust?.allowed_plates || '').split(',')[0]?.trim() || '';
    const defaultPrice = currentRetailPrices.DO_005S || 0;
    const defaultDebt = Number(cust?.debtBalance ?? cust?.current_debt ?? 0);
    setTxForm({
      station_id: userProfile?.station_id || cust?.station_id || allowedStations?.[0]?.id || '',
      seller_name: userProfile?.full_name || '',
      receiver_name: cust?.contact_person || '',
      fuel_type: 'DO_005S',
      volume_liters: mode === 'FUEL_PICKUP' ? 100 : 0,
      unit_price: defaultPrice,
      exact_invoice_amount: '',
      amount: mode === 'FUEL_PICKUP' ? 100 * defaultPrice : defaultDebt,
      vehicle_plate: firstPlate,
      voucher_code: '',
      invoice_code: '',
      paid_at_station: true,
      tx_date: getTodayVN(),
      note: '',
    });
  };

  const handleOpenQuickPayment = () => {
    const firstB2b =
      filteredRows.find((r) => !r.isRetail && (r.debtBalance || 0) > 0) ||
      filteredRows.find((r) => !r.isRetail) ||
      debtRows[0];
    if (!firstB2b) {
      showNotice('flame', 'Chưa có khách hàng B2B trong phạm vi để ghi nhận giao dịch.');
      return;
    }
    openTxModal(firstB2b, canCollectDebt ? 'PAYMENT' : 'FUEL_PICKUP');
  };

  const pickupCalculated = Math.round(
    Number(txForm.volume_liters || 0) * Number(txForm.unit_price || 0)
  );
  const exactInvoice = Number(txForm.exact_invoice_amount || 0);
  const currentTxAmount =
    txMode === 'FUEL_PICKUP'
      ? exactInvoice > 0
        ? exactInvoice
        : pickupCalculated
      : Number(txForm.amount || 0);
  const roundingDiff =
    txMode === 'FUEL_PICKUP' && exactInvoice > 0 ? exactInvoice - pickupCalculated : 0;

  const creditCheck = useMemo(() => {
    if (!txModalCustomer || txMode !== 'FUEL_PICKUP' || !checkCreditEligibility) {
      return { allowed: true, reasons: [] };
    }
    return checkCreditEligibility(
      txModalCustomer,
      currentTxAmount,
      Number(txForm.volume_liters || 0),
      txForm.tx_date
    );
  }, [txModalCustomer, txMode, currentTxAmount, txForm.volume_liters, txForm.tx_date, checkCreditEligibility]);

  const plateCheck = useMemo(() => {
    if (!txModalCustomer || txMode !== 'FUEL_PICKUP') return { allowed: true, reason: '' };
    if (txModalCustomer.is_retail_pool || txModalCustomer.customer_code === 'KH-LE') {
      return { allowed: true, reason: '' };
    }
    const inputPlate = (txForm.vehicle_plate || '').trim().replace(/\s+/g, '').toUpperCase();
    if (!inputPlate) return { allowed: false, reason: 'Chưa nhập biển số xe nhận nhiên liệu.' };
    const allowedList = (txModalCustomer.allowed_plates || '')
      .split(',')
      .map((p) => p.trim().replace(/\s+/g, '').toUpperCase())
      .filter(Boolean);
    if (allowedList.length > 0 && !allowedList.includes(inputPlate)) {
      return {
        allowed: false,
        reason: `Biển số ${txForm.vehicle_plate} chưa nằm trong danh mục xe được duyệt.`,
      };
    }
    return { allowed: true, reason: '' };
  }, [txModalCustomer, txMode, txForm.vehicle_plate]);

  const allViolations = useMemo(() => {
    const list = [...(creditCheck.reasons || [])];
    if (!plateCheck.allowed && plateCheck.reason) list.push(plateCheck.reason);
    return list;
  }, [creditCheck, plateCheck]);

  const isBlocked = allViolations.length > 0;
  const canOverride = canManageLimit;

  const handleTxSubmit = async (e) => {
    e.preventDefault();
    if (!txModalCustomer) return;
    setTxError('');

    if (txMode === 'FUEL_PICKUP' && isBlocked && (!canOverride || !exceptionOverride)) {
      setTxError('Giao dịch vi phạm hạn mức công nợ hoặc biển số xe chưa hợp lệ.');
      return;
    }

    await recordCreditTransaction({
      customer_id: txModalCustomer.id,
      tx_type: txMode,
      ...txForm,
      amount: currentTxAmount,
      exact_invoice_amount: exactInvoice,
      rounding_diff: roundingDiff,
    });
    showNotice(
      'ok',
      txMode === 'PAYMENT'
        ? `Đã ghi nhận thu nợ cho ${txModalCustomer.company_name}.`
        : `Đã ghi nhận phiếu lấy hàng cho ${txModalCustomer.company_name}.`
    );
    setTxModalCustomer(null);
  };

  const handleCreateCustomerSubmit = async (e) => {
    e.preventDefault();
    if (!custForm.company_name.trim()) return;
    await createCreditCustomer(custForm);
    setShowAddCustomerModal(false);
    showNotice('ok', `Đã thêm hợp đồng công nợ cho ${custForm.company_name}.`);
  };

  const openDeleteConfirm = (row) => {
    if (row.isRetail || row.customer_code === 'KH-LE') {
      showNotice('flame', 'Bản ghi Khách hàng bán lẻ vãng lai là hệ thống cố định, không được xóa.');
      return;
    }
    setDeleteError('');
    setDeleteInUse(false);
    setDeleteTarget(row);
  };

  const handleConfirmDelete = async (forceArchive = false) => {
    if (!deleteTarget) return;
    if (deleteTarget.isRetail || deleteTarget.customer_code === 'KH-LE') {
      setDeleteError('Bản ghi Khách hàng bán lẻ vãng lai là hệ thống cố định, không được xóa.');
      return;
    }
    const res = await deleteCreditCustomer(deleteTarget.id, { forceArchive });
    if (!res?.success) {
      setDeleteInUse(Boolean(res?.inUse));
      setDeleteError(
        String(
          res?.message || 'Khách hàng đang còn phát sinh trong sổ cái, không thể xóa cứng.'
        ).replace(/!+$/g, '')
      );
      return;
    }
    showNotice(
      'ok',
      res?.archived
        ? `Đã chuyển ${deleteTarget.company_name} vào trạng thái ngừng giao dịch.`
        : `Đã xóa khách hàng ${deleteTarget.company_name}.`
    );
    setDeleteTarget(null);
  };

  const handleRestoreCustomer = (cust) => {
    if (!canManageLimit) return;
    restoreCreditCustomer(cust.id);
    showNotice('ok', `Đã khôi phục hợp đồng cho ${cust.company_name}.`);
  };

  const handleExcelFileSelect = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setExcelImportForm((prev) => ({ ...prev, file_name: file.name }));
  };

  const handleRunExcelImport = async (e) => {
    e.preventDefault();
    await importDailyExcelReport(excelImportForm);
    showNotice('ok', `Đã đồng bộ báo cáo ngày ${excelImportForm.file_name || ''}.`);
  };

  const partnersWithBalances = useMemo(() => {
    const list = Array.isArray(partners) ? partners : [];
    const ledgerRows = Array.isArray(partnerBalances131?.rows)
      ? partnerBalances131.rows
      : Object.values(partnerBalances131 || {});
    return list.map((p) => {
      const pTax = normalizeTaxKey(p.tax_code);
      const pCode = String(p.partner_code || '').trim().toUpperCase();
      const pName = normalizeTextKey(p.full_name || p.company_name || p.name);
      const matchedCust = debtRows.find((c) => {
        const cTax = normalizeTaxKey(c.tax_code);
        if (pTax.length >= 9 && cTax.length >= 9 && cTax === pTax) return true;
        if (pCode && String(c.customer_code || '').trim().toUpperCase() === pCode) return true;
        if (pName && normalizeTextKey(c.company_name) === pName) return true;
        return false;
      });
      const matchedLedger = ledgerRows.find((r) => {
        const rTax = normalizeTaxKey(r.tax_code);
        if (pTax.length >= 9 && rTax.length >= 9 && rTax === pTax) return true;
        if (pCode && String(r.partner_code || '').trim().toUpperCase() === pCode) return true;
        if (String(r.partner_id || r.id || '') === String(p.id || '')) return true;
        if (pName && normalizeTextKey(r.name) === pName) return true;
        return false;
      });
      const debit131 = matchedCust
        ? Number(matchedCust.debtBalance ?? matchedCust.current_debt ?? 0)
        : matchedLedger
        ? Math.max(
            0,
            Number(matchedLedger.ar_close_debit ?? matchedLedger.ar_closing_debit ?? 0) -
              Number(matchedLedger.ar_close_credit ?? matchedLedger.ar_closing_credit ?? 0)
          )
        : Number(p.opening_debit_131 ?? p.opening_debt ?? 0);
      const credit331 = matchedLedger
        ? Math.max(
            0,
            Number(matchedLedger.ap_close_credit ?? matchedLedger.ap_closing_credit ?? 0) -
              Number(matchedLedger.ap_close_debit ?? matchedLedger.ap_closing_debit ?? 0)
          )
        : Number(p.opening_credit_331 ?? 0);
      const maxOffset = Math.min(Math.max(0, debit131), Math.max(0, credit331));
      return { ...p, debit131, credit331, maxOffset, canOffset: maxOffset > 0 };
    });
  }, [partners, debtRows, partnerBalances131]);

  const filteredPartnerList = useMemo(() => {
    return partnersWithBalances.filter((p) => {
      if (partnerRoleFilter === '131' && !(p.is_customer || p.partner_type === 'CUSTOMER' || p.partner_type === 'BOTH')) {
        return false;
      }
      if (partnerRoleFilter === '331' && !(p.is_supplier || p.partner_type === 'SUPPLIER' || p.partner_type === 'BOTH')) {
        return false;
      }
      if (partnerRoleFilter === 'BOTH' && !(p.partner_type === 'BOTH' || (p.is_customer && p.is_supplier))) {
        return false;
      }
      const q = partnerSearch.trim().toLowerCase();
      if (q) {
        const hay = [p.full_name, p.company_name, p.short_name, p.partner_code, p.tax_code]
          .map((v) => String(v || '').toLowerCase())
          .join(' ');
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [partnersWithBalances, partnerRoleFilter, partnerSearch]);

  const handleSavePartnerEdit = async (e) => {
    e.preventDefault();
    if (!editingPartner || typeof setPartners !== 'function') return;
    const cleanCode = editCode.trim().toUpperCase();
    const cleanShort = editShortName.trim();
    const remoteRes = await updatePartnerShortInfoRemote({
      partnerId: editingPartner.id,
      partnerCode: cleanCode,
      shortName: cleanShort,
    });
    if (remoteRes?.error) {
      showNotice('flame', `Không thể lưu đối tác lên Supabase: ${remoteRes.error}`);
      return;
    }
    setPartners((prev) =>
      (Array.isArray(prev) ? prev : []).map((pt) =>
        pt.id === editingPartner.id
          ? { ...pt, partner_code: cleanCode, short_name: cleanShort }
          : pt
      )
    );
    showNotice('ok', `Đã cập nhật đối tác ${cleanShort || cleanCode}.`);
    setEditingPartner(null);
  };

  const handleExecuteDebtOffset = async (e) => {
    e.preventDefault();
    if (!offsetModalPartner || typeof offsetPartnerDebt !== 'function') return;
    const numAmt = Number(offsetAmount || 0);
    if (numAmt <= 0 || numAmt > offsetModalPartner.maxOffset) {
      showNotice('flame', 'Số tiền bù trừ không hợp lệ hoặc vượt quá số dư đối ứng.');
      return;
    }
    const res = await offsetPartnerDebt(
      { partnerId: offsetModalPartner.id, offsetAmount: numAmt, offsetDate, note: offsetNote },
      userProfile
    );
    if (res?.success) {
      showNotice('ok', res.message || 'Đã lập chứng từ bù trừ công nợ thành công.');
      setOffsetModalPartner(null);
    } else {
      showNotice('flame', res?.message || 'Không thể thực hiện bù trừ công nợ.');
    }
  };

  const handleConfirmDiscountPost = async () => {
    if (!discountConfirmRow || typeof postB2BVolumeDiscount !== 'function') return;
    const res = await postB2BVolumeDiscount(
      {
        customerId: discountConfirmRow.customerId,
        periodMonth: discountMonth,
        liters: discountConfirmRow.totalLiters,
        discountRate: discountConfirmRow.discountRate,
        preTaxDiscount: discountConfirmRow.preTaxDiscount,
        vatDiscount: discountConfirmRow.vatDiscount,
        totalDiscount: discountConfirmRow.totalDiscount,
      },
      userProfile
    );
    setDiscountConfirmRow(null);
    if (res?.success) {
      showNotice('ok', res.message || 'Đã ghi sổ chiết khấu sản lượng 5211.');
    } else {
      showNotice('flame', res?.message || 'Không thể ghi sổ chiết khấu 5211.');
    }
  };

  const toggleRevealPartnerTax = (p) => {
    const nextReveal = !revealedPiiIds[p.id];
    setRevealedPiiIds((prev) => ({ ...prev, [p.id]: nextReveal }));
    if (nextReveal && typeof logAuditEvent === 'function') {
      logAuditEvent({
        action: 'REVEAL_PII',
        action_name: `Xem đầy đủ MST đối tác (${p.partner_code || p.id})`,
        module: 'CREDIT_MANAGEMENT',
        module_name: 'Công nợ B2B',
        target_id: p.partner_code || p.id,
        target_name: p.short_name || p.full_name || '',
      });
    }
  };

  return (
    <div className="space-y-[20px]">
      <style>{`
        @media print {
          body * { visibility: hidden; }
          #printable-reconciliation-sheet, #printable-reconciliation-sheet * { visibility: visible; }
          #printable-reconciliation-sheet { position: fixed; left: 0; top: 0; width: 100%; background: white; padding: 16px; }
        }
      `}</style>

      {/* Tiêu đề màn hình + tối đa 1 nút chính --teal */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="erp-page-title">
            {canViewSupplierDebt ? 'Công nợ KH & NCC' : 'Công nợ B2B'}
          </h1>
          <p className="text-[13px] leading-5 text-[var(--mute)]">
            {canViewSupplierDebt
              ? 'Số dư phải thu khách hàng (131), phải trả nhà cung cấp (331) và bù trừ công nợ theo MST'
              : 'Số dư phải thu 131 đã ghi sổ, tỷ lệ sử dụng hạn mức và tuổi nợ'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {subTab === 'SUPPLIERS_331' ? (
            <Button
              variant="primary"
              size="md"
              icon="ph-paper-plane-tilt"
              onClick={() => setSupplierPayTrigger((n) => n + 1)}
            >
              Lập lệnh trả nợ NCC
            </Button>
          ) : (
            <>
              <Button
                variant="secondary"
                size="md"
                icon="ph-printer"
                onClick={() => setSubTab('RECONCILIATION_PRINT')}
              >
                Xuất đối chiếu
              </Button>
              {canCreateCustomer && (
                <Button
                  variant="secondary"
                  size="md"
                  icon="ph-plus"
                  onClick={() => setShowAddCustomerModal(true)}
                >
                  Thêm hợp đồng
                </Button>
              )}
              <Button
                variant="secondary"
                size="md"
                icon="ph-truck"
                onClick={() => setShowQuickPickupModal(true)}
                className="!border-teal-300 !bg-teal-50/70 !text-teal-800 hover:!bg-teal-100"
              >
                Ghi phiếu lấy hàng B2B
              </Button>
              <Button
                variant="primary"
                size="md"
                icon="ph-hand-coins"
                onClick={handleOpenQuickPayment}
              >
                {canCollectDebt ? 'Ghi nhận thu nợ' : 'Ghi phiếu lấy hàng'}
              </Button>
            </>
          )}
        </div>
      </div>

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

      {/* Thanh chuyển phân hệ con cố định ngay dưới Header (không bị nhảy layout khi chuyển tab KH 131 ↔ NCC 331) */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--line)] pb-2">
        {[
          { id: 'CONTRACTS', label: 'Công nợ KH (131)', icon: 'ph-credit-card' },
          ...(canViewSupplierDebt
            ? [{ id: 'SUPPLIERS_331', label: 'Công nợ NCC (331)', icon: 'ph-buildings' }]
            : []),
          { id: 'CUSTOMER_LEDGER', label: 'Sổ chi tiết 131', icon: 'ph-notebook' },
          { id: 'RECONCILIATION_PRINT', label: 'Đối chiếu A4', icon: 'ph-printer' },
          { id: 'VOLUME_DISCOUNT_5211', label: 'Chiết khấu 5211', icon: 'ph-percent' },
          ...(canViewSupplierDebt
            ? [{ id: 'PARTNERS', label: 'Bù trừ 131/331', icon: 'ph-arrows-left-right' }]
            : []),
        ].map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`h-[32px] px-3 rounded-[var(--radius-md)] text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                active
                  ? 'bg-[var(--teal-soft)] text-[var(--teal)]'
                  : 'bg-[var(--surface)] border border-[var(--line)] text-[var(--ink-2)] hover:border-[var(--line-strong)]'
              }`}
            >
              <i className={`ph ${tab.icon} text-[16px] leading-none`} aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* 4 Thẻ KPI Công nợ Khách hàng 131 (cùng vị trí & kích thước với 4 Thẻ KPI NCC 331) */}
      {subTab !== 'SUPPLIERS_331' && (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-[16px]">
        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
            Tổng hạn mức
          </span>
          <div
            className={
              summary.totalLimit !== null
                ? 'erp-kpi-value truncate'
                : 'text-[15px] font-semibold leading-6 text-[var(--mute)]'
            }
          >
            {formatMoney(summary.totalLimit)}
          </div>
          <span className="text-[11px] leading-4 text-[var(--mute)]">
            Hạn mức tín dụng cấp theo hợp đồng
          </span>
        </div>

        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
            Tổng dư nợ
          </span>
          <div
            className={
              summary.totalDebt !== null
                ? 'erp-kpi-value truncate'
                : 'text-[15px] font-semibold leading-6 text-[var(--mute)]'
            }
          >
            {formatMoney(summary.totalDebt)}
          </div>
          <span className="text-[11px] leading-4 text-[var(--mute)] tabular-nums">
            {summary.prepaidCount > 0 ? (
              <>
                Trả trước (Dư Có 131):{' '}
                <b className="text-emerald-700">{formatMoney(summary.totalPrepaid)}</b> ({summary.prepaidCount} KH)
              </>
            ) : (
              'Số dư công nợ 131 đã ghi sổ'
            )}
          </span>
        </div>

        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
            Nợ quá hạn
          </span>
          <div
            className={
              summary.overdueDebt !== null
                ? 'erp-kpi-value truncate'
                : 'text-[15px] font-semibold leading-6 text-[var(--mute)]'
            }
          >
            {formatMoney(summary.overdueDebt)}
          </div>
          <span className="text-[11px] leading-4 text-[var(--mute)] tabular-nums">
            {summary.overdueCount} khách quá hạn · {summary.lockedCount} vượt hạn mức
          </span>
        </div>

        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
            Số khách hoạt động
          </span>
          <div className="erp-kpi-value">{summary.activeB2bCount}</div>
          <span className="text-[11px] leading-4 text-[var(--mute)]">
            Khách hàng hợp đồng đang theo dõi
          </span>
        </div>
      </div>
      )}

      {/* TAB CÔNG NỢ NHÀ CUNG CẤP (TK 331) - CHỈ GIÁM ĐỐC & KẾ TOÁN */}
      {subTab === 'SUPPLIERS_331' && canViewSupplierDebt && (
        <SupplierDebtTab
          partnerBalancesMap={partnerBalances131}
          onNotify={showNotice}
          openPaySignal={supplierPayTrigger}
        />
      )}

      {/* TAB CHÍNH: BẢNG CÔNG NỢ B2B ĐÚNG 7 CỘT */}
      {subTab === 'CONTRACTS' && (
        <DataTableShell>
          {/* Thanh tìm kiếm & bộ lọc đặt trực tiếp mép trên bảng */}
          <div className="px-3 py-2.5 border-b border-[var(--line)] bg-[var(--surface)] flex flex-col md:flex-row md:items-center justify-between gap-2">
            <div className="relative w-full md:w-[280px]">
              <i
                className="ph ph-magnifying-glass text-[16px] leading-none text-[var(--mute)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                value={localSearch}
                onChange={(e) => setLocalSearch(e.target.value)}
                placeholder="Tìm mã khách, tên công ty, MST..."
                aria-label="Tìm công nợ B2B"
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
                value={contractTierFilter}
                onChange={(e) => setContractTierFilter(e.target.value)}
                aria-label="Lọc nhóm hợp đồng B2B hay vãng lai"
                className="erp-input cursor-pointer"
              >
                <option value="ALL">Tất cả nhóm KH (HĐ &amp; Vãng lai)</option>
                <option value="CONTRACT">Chỉ Khách ký HĐ công nợ (131 riêng)</option>
                <option value="WALKIN">Công ty vãng lai có MST (→ KHACH_LE)</option>
              </select>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                aria-label="Lọc theo trạng thái nợ"
                className="erp-input cursor-pointer"
              >
                <option value="ALL">Tất cả trạng thái</option>
                <option value="IN_TERM">Trong hạn</option>
                <option value="PREPAID">Trả trước (Dư Có 131)</option>
                <option value="WARNING">Sắp đến hạn</option>
                <option value="OVERDUE">Quá hạn</option>
                <option value="OVER_LIMIT">Vượt hạn mức</option>
                <option value="ARCHIVED">Lưu trữ</option>
              </select>
            </div>
          </div>

          <table className="erp-table">
            <thead>
              <tr>
                <th
                  data-sorted={sortConfig.key === 'company_name'}
                  onClick={() => toggleSort('company_name')}
                  className="cursor-pointer select-none"
                >
                  Khách hàng
                  <SortArrow
                    active={sortConfig.key === 'company_name'}
                    direction={sortConfig.dir}
                  />
                </th>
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
                <th
                  data-sorted={sortConfig.key === 'debt'}
                  onClick={() => toggleSort('debt')}
                  className="num cursor-pointer select-none"
                >
                  Dư nợ
                  <SortArrow active={sortConfig.key === 'debt'} direction={sortConfig.dir} />
                </th>
                <th
                  data-sorted={sortConfig.key === 'debt_ratio'}
                  onClick={() => toggleSort('debt_ratio')}
                  className="cursor-pointer select-none min-w-[160px]"
                >
                  Tỷ lệ dùng hạn mức
                  <SortArrow
                    active={sortConfig.key === 'debt_ratio'}
                    direction={sortConfig.dir}
                  />
                </th>
                <th className="num">Tuổi nợ</th>
                <th>Trạng thái</th>
                <th className="text-right">Hành động</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-0">
                    <EmptyState
                      message={
                        roleCode === 'STATION_MGR' && allowedStations.length === 0
                          ? 'Tài khoản chưa được gán trạm phụ trách.'
                          : 'Không tìm thấy dữ liệu công nợ phù hợp.'
                      }
                      actionHint="Kiểm tra lại bộ lọc hoặc kỳ sổ cái 131."
                      className="border-0 rounded-none"
                    />
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => (
                  <tr
                    key={row.id}
                    className={row.isRetail ? '!bg-[var(--surface-muted)]' : ''}
                  >
                    <td className="min-w-[240px]">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedLedgerCustId(row.id);
                          setSubTab('CUSTOMER_LEDGER');
                        }}
                        className="text-left cursor-pointer group"
                      >
                        <div className="text-[13px] font-semibold text-[var(--ink)] group-hover:text-[var(--teal)]">
                          {row.company_name}
                        </div>
                        <div className="flex items-center gap-2 text-[11px] leading-4 text-[var(--mute)] flex-wrap">
                          <span className="erp-mono">{row.customer_code}</span>
                          {row.isRetail ? (
                            <span>Hệ thống cố định</span>
                          ) : isContractB2BCustomer(row) ? (
                            <span className="px-1.5 py-0.5 rounded bg-teal-50 text-teal-700 font-semibold text-[10px]">
                              HĐ công nợ{row.contract_no ? ` (${row.contract_no})` : ''}
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 font-medium text-[10px]">
                              Vãng lai → KHACH_LE
                            </span>
                          )}
                        </div>
                      </button>
                    </td>

                    <td className="num whitespace-nowrap">
                      {row.isRetail
                        ? 'Không nợ'
                        : row.hasLimit
                        ? formatMoney(row.credit_limit)
                        : 'Chưa có dữ liệu'}
                    </td>

                    <td className="num font-semibold whitespace-nowrap">
                      {row.prepaidBalance > 0 ? (
                        <div>
                          <div className="text-emerald-700">Trả trước: {formatMoney(row.prepaidBalance)}</div>
                          <div className="text-[10px] font-medium text-emerald-600/80">Dư Có TK 131</div>
                        </div>
                      ) : row.debtBalance !== null ? (
                        formatMoney(row.debtBalance)
                      ) : (
                        'Chưa có dữ liệu'
                      )}
                    </td>

                    <td className="whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <div className="w-[88px] h-[6px] rounded-[3px] bg-[var(--surface-muted)] overflow-hidden shrink-0">
                          <div
                            className={`h-full rounded-[3px] ${row.barColor}`}
                            style={{
                              width: `${
                                row.usagePct !== null ? Math.min(100, row.usagePct) : 0
                              }%`,
                            }}
                          />
                        </div>
                        <span className="num text-[13px] font-semibold w-10 text-right tabular-nums">
                          {formatPercent(row.usagePct)}
                        </span>
                      </div>
                    </td>

                    <td className="num whitespace-nowrap">{row.debtAgeText}</td>

                    <td className="whitespace-nowrap">
                      <Badge tone={row.statusTone} variant="soft">
                        {row.statusLabel}
                      </Badge>
                    </td>

                    <td className="text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {row.is_active === false && canManageLimit ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => handleRestoreCustomer(row)}
                          >
                            Khôi phục
                          </Button>
                        ) : (
                          <>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                if (!row.isRetail && canCollectDebt) {
                                  openTxModal(row, 'PAYMENT');
                                } else {
                                  setSelectedLedgerCustId(row.id);
                                  setSubTab('CUSTOMER_LEDGER');
                                }
                              }}
                            >
                              {!row.isRetail && canCollectDebt ? 'Thu nợ' : 'Sổ 131'}
                            </Button>

                            {canManageLimit && !row.isRetail && (
                              <button
                                type="button"
                                disabled={togglingContractId === row.id}
                                onClick={() => handleToggleContractCustomer(row)}
                                title={
                                  isContractB2BCustomer(row)
                                    ? 'Chuyển sang vãng lai (gom 131 vào KHACH_LE)'
                                    : 'Đánh dấu là Khách ký Hợp đồng công nợ (treo 131 riêng)'
                                }
                                className={`px-2 py-1 rounded-[var(--radius-md)] text-[11px] font-semibold border transition cursor-pointer disabled:opacity-50 ${
                                  isContractB2BCustomer(row)
                                    ? 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                                    : 'border-teal-200 bg-teal-50 text-teal-700 hover:bg-teal-100'
                                }`}
                              >
                                {togglingContractId === row.id
                                  ? '...'
                                  : isContractB2BCustomer(row)
                                  ? 'Bỏ HĐ'
                                  : 'Đánh dấu HĐ'}
                              </button>
                            )}

                            {canManageLimit && !row.isRetail && (
                              <button
                                type="button"
                                onClick={() => openDeleteConfirm(row)}
                                title="Xóa hoặc ngừng theo dõi công nợ"
                                aria-label={`Xóa ${row.customer_code}`}
                                className="w-7 h-7 inline-flex items-center justify-center rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--flame)] hover:bg-[var(--flame-soft)] cursor-pointer"
                              >
                                <i className="ph ph-trash text-[16px] leading-none" aria-hidden="true" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </DataTableShell>
      )}

      {/* SUB-TAB 2: SỔ CHI TIẾT 131 */}
      {subTab === 'CUSTOMER_LEDGER' && activeLedgerCustomer && (
        <DataTableShell>
          <div className="px-4 py-3 border-b border-[var(--line)] bg-[var(--surface)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedLedgerCustId}
                onChange={(e) => setSelectedLedgerCustId(e.target.value)}
                aria-label="Chọn khách hàng xem sổ 131"
                className="erp-input font-semibold"
              >
                {scopedCustomers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customer_code} - {c.company_name}
                  </option>
                ))}
              </select>
              <span className="text-[13px] text-[var(--mute)] tabular-nums">
                Đầu kỳ: <b className="text-[var(--ink)]">{formatMoney(activeLedgerOpening)}</b>
              </span>
            </div>

            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => openTxModal(activeLedgerCustomer, 'FUEL_PICKUP')}
              >
                Ghi lấy hàng
              </Button>
              {canCollectDebt && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => openTxModal(activeLedgerCustomer, 'PAYMENT')}
                >
                  Thu nợ
                </Button>
              )}
              {canManageLimit && !activeLedgerCustomer.is_retail_pool && (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={activeLedgerCustomer.is_locked ? 'ph-lock-open' : 'ph-lock'}
                  onClick={() => toggleCustomerLock(activeLedgerCustomer.id)}
                >
                  {activeLedgerCustomer.is_locked ? 'Mở khóa' : 'Khóa bơm'}
                </Button>
              )}
            </div>
          </div>

          <table className="erp-table">
            <thead>
              <tr>
                <th>Ngày</th>
                <th>Người nhận / Biển số</th>
                <th>Mặt hàng</th>
                <th className="num">Số lượng</th>
                <th className="num">Đơn giá</th>
                <th className="num">Phát sinh tăng</th>
                <th className="num">Phát sinh giảm</th>
                <th className="num">Số dư lũy kế</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td colSpan={7} className="text-[13px] font-semibold text-[var(--ink)]">
                  Số dư đầu kỳ chuyển sang
                </td>
                <td className="num font-semibold">
                  {activeLedgerOpening < 0 ? (
                    <span className="text-emerald-700">Trả trước: {formatMoney(Math.abs(activeLedgerOpening))}</span>
                  ) : (
                    formatMoney(activeLedgerOpening)
                  )}
                </td>
              </tr>
              {customerLedgerRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="text-center py-6 text-[13px] text-[var(--mute)]">
                    Chưa phát sinh giao dịch trong kỳ
                  </td>
                </tr>
              ) : (
                customerLedgerRows.map((row) => (
                  <tr key={row.id}>
                    <td className="erp-mono text-[13px] whitespace-nowrap">
                      {formatDateVN(row.tx_date) || row.tx_date}
                    </td>
                    <td className="text-[13px] max-w-[340px]">
                      <div className="line-clamp-2">{row.receiver_name || '—'}</div>
                      {row.vehicle_plate && row.vehicle_plate !== '-' && (
                        <div className="erp-mono text-[11px] text-[var(--mute)]">
                          {row.vehicle_plate}
                        </div>
                      )}
                    </td>
                    <td className="text-[13px] whitespace-nowrap">
                      {row.tx_type === 'FUEL_PICKUP'
                        ? FUEL_SHORT[row.fuel_type] || row.fuel_type
                        : row.tx_type === 'INVOICE_131'
                        ? `Hóa đơn (${(row.contra_accounts || []).join(', ') || '5111'})`
                        : `Thanh toán (${(row.contra_accounts || []).join(', ') || '1121/1111'})`}
                    </td>
                    <td className="num whitespace-nowrap">
                      {row.volume_liters > 0 ? `${formatLiters(row.volume_liters)} L` : '—'}
                    </td>
                    <td className="num whitespace-nowrap">
                      {row.unit_price > 0 ? formatMoney(row.unit_price) : '—'}
                    </td>
                    <td className="num whitespace-nowrap">
                      {row.increase > 0 ? formatMoney(row.increase) : '—'}
                    </td>
                    <td className="num whitespace-nowrap text-[var(--ok)]">
                      {row.decrease > 0 ? formatMoney(row.decrease) : '—'}
                    </td>
                    <td className="num font-semibold whitespace-nowrap">
                      {row.runningBalance < 0 ? (
                        <span className="text-emerald-700">
                          Trả trước: {formatMoney(Math.abs(row.runningBalance))}
                        </span>
                      ) : (
                        formatMoney(row.runningBalance)
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </DataTableShell>
      )}

      {/* SUB-TAB 3: ĐỐI CHIẾU A4 & IMPORT */}
      {subTab === 'RECONCILIATION_PRINT' && activeLedgerCustomer && (
        <div className="space-y-4">
          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-4">
            <h2 className="erp-card-title mb-3">Nhập file báo cáo ngày của trạm</h2>
            <form onSubmit={handleRunExcelImport} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
              <div className="space-y-1">
                <label className="block erp-label">File báo cáo Excel</label>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleExcelFileSelect}
                  className="erp-input w-full py-1"
                />
              </div>
              <div className="space-y-1">
                <label className="block erp-label">Trạm nhận dữ liệu</label>
                <select
                  value={excelImportForm.station_id}
                  onChange={(e) =>
                    setExcelImportForm({ ...excelImportForm, station_id: e.target.value })
                  }
                  className="erp-input w-full"
                >
                  {allowedStations.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.station_code} - {st.station_name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="block erp-label">Doanh thu ngày (VNĐ)</label>
                <CurrencyInput
                  value={excelImportForm.total_revenue}
                  onChange={(val) => setExcelImportForm({ ...excelImportForm, total_revenue: val })}
                  className="erp-input w-full font-semibold"
                />
              </div>
              <Button variant="secondary" size="md" type="submit" icon="ph-upload-simple">
                Đồng bộ ERP
              </Button>
            </form>
          </div>

          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-2">
              <select
                value={selectedLedgerCustId}
                onChange={(e) => setSelectedLedgerCustId(e.target.value)}
                aria-label="Chọn khách hàng in đối chiếu"
                className="erp-input font-semibold"
              >
                {scopedCustomers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customer_code} - {c.company_name}
                  </option>
                ))}
              </select>
              <Button variant="secondary" size="md" icon="ph-printer" onClick={() => window.print()}>
                In đối chiếu A4
              </Button>
            </div>

            <div id="printable-reconciliation-sheet" className="p-6 text-[var(--ink)] bg-[var(--surface)]">
              <div className="flex justify-between items-start border-b border-[var(--ink)] pb-3 mb-4 text-[13px]">
                <div>
                  <h2 className="text-[14px] font-bold">
                    {systemConfig?.companyLegal?.companyName || 'Đơn vị bán hàng'}
                  </h2>
                  <p className="text-[var(--ink-2)]">
                    STK: {systemConfig?.companyLegal?.bankAccounts?.[0]?.accountNumber || 'Chưa cấu hình'}
                  </p>
                </div>
                <div className="text-right">
                  <div className="erp-mono font-semibold">Mã KH: {activeLedgerCustomer.customer_code}</div>
                  <div className="text-[var(--mute)]">Ngày lập: {formatDateVN(getTodayVN())}</div>
                </div>
              </div>

              <div className="mb-4 text-[13px] p-3 rounded-[var(--radius-md)] bg-[var(--surface-muted)] border border-[var(--line)]">
                <p className="font-semibold">Kính gửi: {activeLedgerCustomer.company_name}</p>
                <p>Địa chỉ: {activeLedgerCustomer.address || 'Chưa có dữ liệu'}</p>
                <p>
                  MST: <span className="erp-mono">{activeLedgerCustomer.tax_code || '—'}</span>
                </p>
              </div>

              <table className="erp-table border border-[var(--line)] mb-6">
                <thead>
                  <tr>
                    <th>Ngày</th>
                    <th>Biển số</th>
                    <th className="num">Xăng (L)</th>
                    <th className="num">Dầu DO (L)</th>
                    <th className="num">Thành tiền</th>
                    <th>Mã HĐĐT</th>
                  </tr>
                </thead>
                <tbody>
                  {customerLedgerRows
                    .filter((r) => r.tx_type === 'FUEL_PICKUP')
                    .map((r) => {
                      const isDo = r.fuel_type === 'DO_005S' || r.fuel_type === 'DO_0001S' || r.fuel_type === 'DO-0001S';
                      return (
                        <tr key={r.id}>
                          <td className="erp-mono">{formatDateVN(r.tx_date) || r.tx_date}</td>
                          <td className="erp-mono">{r.vehicle_plate || '—'}</td>
                          <td className="num">{!isDo ? formatLiters(r.volume_liters) : '—'}</td>
                          <td className="num">{isDo ? formatLiters(r.volume_liters) : '—'}</td>
                          <td className="num font-semibold">{formatMoney(r.amount)}</td>
                          <td className="erp-mono">{r.invoice_code || r.voucher_code || '—'}</td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 4: CHIẾT KHẤU SẢN LƯỢNG 5211 */}
      {subTab === 'VOLUME_DISCOUNT_5211' && (
        <DataTableShell>
          <div className="px-4 py-3 border-b border-[var(--line)] bg-[var(--surface)] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="erp-card-title">Chiết khấu thương mại sản lượng B2B (TK 5211)</h2>
              <p className="erp-caption">Hạch toán Nợ 5211 / Nợ 33311 / Có 131 theo kỳ tháng</p>
            </div>
            <input
              type="month"
              value={discountMonth}
              onChange={(e) => setDiscountMonth(e.target.value)}
              aria-label="Kỳ xét chiết khấu"
              className="erp-input"
            />
          </div>

          <table className="erp-table">
            <thead>
              <tr>
                <th>Khách hàng</th>
                <th>Chính sách</th>
                <th className="num">Sản lượng tháng</th>
                <th className="num">Mức CK</th>
                <th className="num">Giảm nợ (131)</th>
                <th className="text-right">Hành động</th>
              </tr>
            </thead>
            <tbody>
              {discountResults.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-0">
                    <EmptyState message="Chưa có dữ liệu chiết khấu sản lượng trong kỳ." className="border-0 rounded-none" />
                  </td>
                </tr>
              ) : (
                discountResults.map((row) => (
                  <tr key={row.customerId}>
                    <td>
                      <div className="font-semibold text-[13px]">{row.companyName}</div>
                      <div className="erp-mono text-[11px] text-[var(--mute)]">{row.customerCode}</div>
                    </td>
                    <td>
                      <Badge tone={row.discountEnabled ? 'ok' : 'neutral'} variant="soft">
                        {row.discountEnabled ? 'Đang áp dụng' : 'Chưa bật'}
                      </Badge>
                    </td>
                    <td className="num">{formatLiters(row.totalLiters)} L</td>
                    <td className="num">{row.discountRate > 0 ? `${formatMoneyNum(row.discountRate)} ₫/L` : '—'}</td>
                    <td className="num font-semibold">{formatMoney(row.totalDiscount)}</td>
                    <td className="text-right">
                      {row.totalDiscount > 0 ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setDiscountConfirmRow(row)}
                        >
                          Ghi sổ 5211
                        </Button>
                      ) : (
                        <span className="text-[11px] text-[var(--mute)]">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </DataTableShell>
      )}

      {/* SUB-TAB 5: BÙ TRỪ CÔNG NỢ 131 / 331 */}
      {subTab === 'PARTNERS' && (
        <DataTableShell>
          <div className="px-3 py-2.5 border-b border-[var(--line)] bg-[var(--surface)] flex flex-col md:flex-row md:items-center justify-between gap-2">
            <div className="relative w-full md:w-[280px]">
              <i className="ph ph-magnifying-glass text-[16px] text-[var(--mute)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={partnerSearch}
                onChange={(e) => setPartnerSearch(e.target.value)}
                placeholder="Tìm mã đối tác, MST, tên..."
                className="erp-input erp-input-search w-full !pl-9"
              />
            </div>

            <select
              value={partnerRoleFilter}
              onChange={(e) => setPartnerRoleFilter(e.target.value)}
              aria-label="Lọc loại đối tác"
              className="erp-input"
            >
              <option value="ALL">Tất cả đối tác</option>
              <option value="131">Phải thu 131</option>
              <option value="331">Phải trả 331</option>
              <option value="BOTH">Kiêm 131 & 331</option>
            </select>
          </div>

          <table className="erp-table">
            <thead>
              <tr>
                <th>Mã đối tác</th>
                <th>Tên đối tác</th>
                <th>MST</th>
                <th>Phân loại</th>
                <th className="num">Dư 131 (Thu)</th>
                <th className="num">Dư 331 (Trả)</th>
                <th className="num">Đối trừ tối đa</th>
                <th className="text-right">Hành động</th>
              </tr>
            </thead>
            <tbody>
              {filteredPartnerList.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-0">
                    <EmptyState message="Không có đối tác phù hợp điều kiện lọc." className="border-0 rounded-none" />
                  </td>
                </tr>
              ) : (
                filteredPartnerList.map((p) => {
                  const isBoth = p.partner_type === 'BOTH' || (p.is_customer && p.is_supplier);
                  const isCust = p.is_customer || p.partner_type === 'CUSTOMER';
                  const revealed = Boolean(revealedPiiIds[p.id]);
                  return (
                    <tr key={p.id}>
                      <td className="erp-mono text-[13px] font-medium">
                        {p.partner_code || p.customer_code || '—'}
                      </td>
                      <td className="text-[13px] font-semibold">
                        {p.short_name || p.full_name || p.company_name}
                      </td>
                      <td className="erp-mono text-[13px]">
                        <div className="inline-flex items-center gap-1.5">
                          <span>{p.tax_code ? formatMaskedField('mst', p.tax_code, revealed) : '—'}</span>
                          {p.tax_code && (
                            <button
                              type="button"
                              onClick={() => toggleRevealPartnerTax(p)}
                              className="text-[var(--mute)] hover:text-[var(--teal)] cursor-pointer"
                              aria-label="Hiện MST"
                            >
                              <i className={`ph ${revealed ? 'ph-eye-slash' : 'ph-eye'} text-[14px]`} />
                            </button>
                          )}
                        </div>
                      </td>
                      <td>
                        <Badge tone={isBoth ? 'fuel' : isCust ? 'teal' : 'neutral'} variant="soft">
                          {isBoth ? '131 & 331' : isCust ? 'Khách 131' : 'NCC 331'}
                        </Badge>
                      </td>
                      <td className="num">{formatMoney(p.debit131)}</td>
                      <td className="num">{formatMoney(p.credit331)}</td>
                      <td className="num font-semibold">
                        {p.maxOffset > 0 ? formatMoney(p.maxOffset) : '—'}
                      </td>
                      <td className="text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {p.canOffset && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                setOffsetModalPartner(p);
                                setOffsetAmount(String(p.maxOffset || 0));
                                setOffsetDate(getTodayVN());
                                setOffsetNote(`Bù trừ công nợ 331/131 đối tác ${p.short_name || p.full_name}`);
                              }}
                            >
                              Bù trừ 331/131
                            </Button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPartner(p);
                              setEditCode(p.partner_code || '');
                              setEditShortName(p.short_name || '');
                            }}
                            title="Sửa mã đối tác"
                            aria-label="Sửa mã đối tác"
                            className="w-7 h-7 inline-flex items-center justify-center rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
                          >
                            <i className="ph ph-pencil-simple text-[16px] leading-none" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </DataTableShell>
      )}

      {/* MODAL THÊM HỢP ĐỒNG CÔNG NỢ */}
      {showAddCustomerModal && (
        <div className="fixed inset-0 bg-[#12232B]/40 z-50 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-lg w-full border border-[var(--line)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <h3 className="erp-card-title">Thêm hợp đồng công nợ B2B</h3>
              <button
                type="button"
                onClick={() => setShowAddCustomerModal(false)}
                className="w-8 h-8 flex items-center justify-center text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" />
              </button>
            </div>
            <form onSubmit={handleCreateCustomerSubmit} className="p-4 space-y-3">
              <div className="grid grid-cols-3 gap-3">
                <FieldInput
                  label="Mã KH *"
                  required
                  value={custForm.customer_code}
                  onChange={(e) =>
                    setCustForm({ ...custForm, customer_code: e.target.value.toUpperCase() })
                  }
                  inputClassName="erp-mono"
                />
                <FieldInput
                  label="Tên doanh nghiệp *"
                  required
                  value={custForm.company_name}
                  onChange={(e) => setCustForm({ ...custForm, company_name: e.target.value })}
                  className="col-span-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <FieldInput
                  label="Mã số thuế (tự lấy làm Mã KH)"
                  value={custForm.tax_code}
                  onChange={(e) => {
                    const nextTax = e.target.value;
                    const normalizedTax = normalizeTaxCodeDisplay(nextTax);
                    setCustForm((prev) => ({
                      ...prev,
                      tax_code: nextTax,
                      customer_code: isValidTaxCodeForPartnerCode(normalizedTax)
                        ? normalizedTax
                        : prev.customer_code,
                    }));
                  }}
                  inputClassName="erp-mono"
                />
                <div className="space-y-1">
                  <label className="block erp-label">Hạn mức (VNĐ) *</label>
                  <CurrencyInput
                    required
                    value={custForm.credit_limit}
                    onChange={(val) => setCustForm({ ...custForm, credit_limit: val })}
                    className="erp-input w-full font-semibold"
                  />
                </div>
              </div>
              <FieldInput
                label="Biển số xe đăng ký"
                value={custForm.allowed_plates}
                onChange={(e) => setCustForm({ ...custForm, allowed_plates: e.target.value })}
                inputClassName="erp-mono"
              />
              <div className="flex justify-end gap-2 pt-2 border-t border-[var(--line)]">
                <Button variant="secondary" size="md" onClick={() => setShowAddCustomerModal(false)}>
                  Hủy
                </Button>
                <button
                  type="submit"
                  className="h-[32px] px-3 rounded-[var(--radius-md)] bg-[var(--teal)] text-white text-[13px] font-semibold hover:bg-[var(--teal-hover)] cursor-pointer"
                >
                  Lưu hợp đồng
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL GHI THU NỢ / LẤY XĂNG KÝ SỔ */}
      {txModalCustomer && (
        <div className="fixed inset-0 bg-[#12232B]/40 z-50 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-md w-full border border-[var(--line)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <div>
                <span className="erp-mono text-[11px] font-semibold text-[var(--teal)]">
                  {txModalCustomer.customer_code}
                </span>
                <h3 className="erp-card-title">
                  {txMode === 'FUEL_PICKUP' ? 'Ghi phiếu lấy nhiên liệu' : 'Ghi nhận thu nợ 131'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setTxModalCustomer(null)}
                className="w-8 h-8 flex items-center justify-center text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" />
              </button>
            </div>

            <form onSubmit={handleTxSubmit} className="p-4 space-y-3 text-[13px]">
              {txError && (
                <div className="p-2.5 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)] text-[13px] text-[var(--flame)]">
                  {txError}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <FieldInput
                  label="Nhân viên thực hiện"
                  value={txForm.seller_name}
                  onChange={(e) => setTxForm({ ...txForm, seller_name: e.target.value })}
                />
                <FieldInput
                  label="Người ký nhận *"
                  required
                  value={txForm.receiver_name}
                  onChange={(e) => setTxForm({ ...txForm, receiver_name: e.target.value })}
                />
              </div>

              {txMode === 'FUEL_PICKUP' ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <FieldInput
                      label="Biển số xe *"
                      required
                      value={txForm.vehicle_plate}
                      onChange={(e) =>
                        setTxForm({ ...txForm, vehicle_plate: e.target.value.toUpperCase() })
                      }
                      inputClassName="erp-mono"
                    />
                    <div className="space-y-1">
                      <label className="block erp-label">Mặt hàng</label>
                      <select
                        value={txForm.fuel_type}
                        onChange={(e) => {
                          const fType = e.target.value;
                          const uPrice = currentRetailPrices[fType] || 21150;
                          setTxForm({
                            ...txForm,
                            fuel_type: fType,
                            unit_price: uPrice,
                            amount: Math.round(Number(txForm.volume_liters || 0) * uPrice),
                          });
                        }}
                        className="erp-input w-full"
                      >
                        <option value="DO_005S">Dầu DO 0,05S</option>
                        <option value="DO_0001S">Dầu DO 0,001S-V</option>
                        <option value="RON95_III">Xăng E10 RON 95-III</option>
                        <option value="RON95_V">Xăng E10 RON 95-V</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <FieldInput
                      label="Số lượng (Lít) *"
                      type="number"
                      step="0.01"
                      required
                      value={txForm.volume_liters}
                      onChange={(e) => {
                        const v = e.target.value;
                        setTxForm({
                          ...txForm,
                          volume_liters: v,
                          amount: Math.round(Number(v || 0) * Number(txForm.unit_price || 0)),
                        });
                      }}
                    />
                    <FieldInput
                      label="Mã hóa đơn"
                      value={txForm.invoice_code}
                      onChange={(e) => setTxForm({ ...txForm, invoice_code: e.target.value })}
                      inputClassName="erp-mono"
                    />
                  </div>
                  {isBlocked && (
                    <div className="p-2.5 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)] text-[12px] text-[var(--flame)] space-y-1">
                      {allViolations.map((reason, idx) => (
                        <p key={idx}>{String(reason).replace(/!+$/g, '')}</p>
                      ))}
                      {canOverride && (
                        <label className="flex items-center gap-2 pt-1 font-semibold cursor-pointer text-[var(--ink)]">
                          <input
                            type="checkbox"
                            checked={exceptionOverride}
                            onChange={(e) => setExceptionOverride(e.target.checked)}
                          />
                          <span>Mở khóa ngoại lệ xuất hàng</span>
                        </label>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <label className="flex items-center gap-2 p-2.5 rounded-[var(--radius-md)] bg-[var(--surface-muted)] border border-[var(--line)] cursor-pointer text-[13px]">
                  <input
                    type="checkbox"
                    checked={txForm.paid_at_station}
                    onChange={(e) => setTxForm({ ...txForm, paid_at_station: e.target.checked })}
                  />
                  <span>Thu tiền mặt tại trạm (cộng vào quỹ trạm)</span>
                </label>
              )}

              <div className="space-y-1">
                <label className="block erp-label">Số tiền ghi nhận (VNĐ) *</label>
                <CurrencyInput
                  required
                  value={txMode === 'FUEL_PICKUP' ? currentTxAmount : txForm.amount}
                  onChange={(val) => setTxForm({ ...txForm, amount: val })}
                  className="erp-input w-full font-semibold"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-[var(--line)]">
                <Button variant="secondary" size="md" onClick={() => setTxModalCustomer(null)}>
                  Hủy
                </Button>
                <button
                  type="submit"
                  disabled={txMode === 'FUEL_PICKUP' && isBlocked && (!canOverride || !exceptionOverride)}
                  className="h-[32px] px-3 rounded-[var(--radius-md)] bg-[var(--teal)] text-white text-[13px] font-semibold hover:bg-[var(--teal-hover)] disabled:opacity-50 cursor-pointer"
                >
                  Lưu giao dịch
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL XÁC NHẬN XÓA AN TOÀN (DANGER 40px) */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-[#12232B]/40 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-md w-full border border-[var(--line)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <h3 className="erp-card-title">Xác nhận xóa khách hàng</h3>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="w-8 h-8 flex items-center justify-center text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-[13px]">
              <p className="text-[var(--ink)]">
                Bạn xác nhận xóa{' '}
                <span className="erp-mono font-semibold">{deleteTarget.customer_code}</span>{' '}
                ({deleteTarget.company_name}).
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
              {deleteInUse ? (
                <Button variant="secondary" size="lg" onClick={() => handleConfirmDelete(true)}>
                  Chuyển lưu trữ
                </Button>
              ) : (
                <Button variant="danger" size="lg" onClick={() => handleConfirmDelete(false)}>
                  Xác nhận xóa
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL XÁC NHẬN GHI SỔ CHIẾT KHẤU 5211 */}
      {discountConfirmRow && (
        <div className="fixed inset-0 z-50 bg-[#12232B]/40 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-md w-full border border-[var(--line)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <h3 className="erp-card-title">Xác nhận ghi sổ chiết khấu 5211</h3>
              <button
                type="button"
                onClick={() => setDiscountConfirmRow(null)}
                className="w-8 h-8 flex items-center justify-center text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" />
              </button>
            </div>
            <div className="p-4 text-[13px] space-y-2">
              <p>
                Ghi sổ chiết khấu kỳ {discountMonth} cho <b>{discountConfirmRow.companyName}</b> với tổng giảm trừ công nợ{' '}
                <b className="tabular-nums">{formatMoney(discountConfirmRow.totalDiscount)}</b>.
              </p>
            </div>
            <div className="px-4 py-3 bg-[var(--surface-muted)] border-t border-[var(--line)] flex items-center justify-end gap-2">
              <Button variant="secondary" size="lg" onClick={() => setDiscountConfirmRow(null)}>
                Hủy
              </Button>
              <button
                type="button"
                onClick={handleConfirmDiscountPost}
                className="h-[40px] px-3 rounded-[var(--radius-md)] bg-[var(--teal)] text-white text-[13px] font-semibold hover:bg-[var(--teal-hover)] cursor-pointer"
              >
                Xác nhận ghi sổ
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL SỬA MÃ ĐỐI TÁC */}
      {editingPartner && (
        <div className="fixed inset-0 bg-[#12232B]/40 flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-md w-full border border-[var(--line)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <h3 className="erp-card-title">Sửa thông tin đối tác</h3>
              <button
                type="button"
                onClick={() => setEditingPartner(null)}
                className="w-8 h-8 flex items-center justify-center text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" />
              </button>
            </div>
            <form onSubmit={handleSavePartnerEdit} className="p-4 space-y-3">
              <FieldInput
                label="Mã đối tác *"
                required
                value={editCode}
                onChange={(e) => setEditCode(e.target.value.toUpperCase())}
                inputClassName="erp-mono"
              />
              <FieldInput
                label="Tên viết tắt *"
                required
                value={editShortName}
                onChange={(e) => setEditShortName(e.target.value)}
              />
              <div className="flex justify-end gap-2 pt-2 border-t border-[var(--line)]">
                <Button variant="secondary" size="md" onClick={() => setEditingPartner(null)}>
                  Hủy
                </Button>
                <button
                  type="submit"
                  className="h-[32px] px-3 rounded-[var(--radius-md)] bg-[var(--teal)] text-white text-[13px] font-semibold hover:bg-[var(--teal-hover)] cursor-pointer"
                >
                  Lưu thay đổi
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL BÙ TRỪ 331/131 */}
      {offsetModalPartner && (
        <div className="fixed inset-0 bg-[#12232B]/40 flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-lg w-full border border-[var(--line)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <h3 className="erp-card-title">Bù trừ công nợ 331 / 131</h3>
              <button
                type="button"
                onClick={() => setOffsetModalPartner(null)}
                className="w-8 h-8 flex items-center justify-center text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" />
              </button>
            </div>
            <form onSubmit={handleExecuteDebtOffset} className="p-4 space-y-3">
              <div className="grid grid-cols-3 gap-2 p-2.5 rounded-[var(--radius-md)] bg-[var(--surface-muted)] border border-[var(--line)] text-[12px]">
                <div>
                  <span className="erp-label block">Phải thu 131</span>
                  <b className="tabular-nums">{formatMoney(offsetModalPartner.debit131)}</b>
                </div>
                <div>
                  <span className="erp-label block">Phải trả 331</span>
                  <b className="tabular-nums">{formatMoney(offsetModalPartner.credit331)}</b>
                </div>
                <div>
                  <span className="erp-label block">Đối trừ tối đa</span>
                  <b className="tabular-nums text-[var(--teal)]">{formatMoney(offsetModalPartner.maxOffset)}</b>
                </div>
              </div>
              <div className="space-y-1">
                <label className="block erp-label">Số tiền bù trừ (VNĐ) *</label>
                <CurrencyInput
                  min={1}
                  max={offsetModalPartner.maxOffset}
                  required
                  value={offsetAmount}
                  onChange={(val) => setOffsetAmount(val)}
                  className="erp-input w-full font-semibold"
                />
              </div>
              <FieldInput
                label="Ngày chứng từ *"
                type="date"
                required
                value={offsetDate}
                onChange={(e) => setOffsetDate(e.target.value)}
              />
              <FieldInput
                label="Diễn giải"
                value={offsetNote}
                onChange={(e) => setOffsetNote(e.target.value)}
              />
              <div className="flex justify-end gap-2 pt-2 border-t border-[var(--line)]">
                <Button variant="secondary" size="md" onClick={() => setOffsetModalPartner(null)}>
                  Hủy
                </Button>
                <button
                  type="submit"
                  className="h-[32px] px-3 rounded-[var(--radius-md)] bg-[var(--teal)] text-white text-[13px] font-semibold hover:bg-[var(--teal-hover)] cursor-pointer"
                >
                  Lập chứng từ bù trừ
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <QuickFuelPickupModal
        isOpen={showQuickPickupModal}
        onClose={() => setShowQuickPickupModal(false)}
        defaultStationId={userProfile?.station_id || (stationFilter !== 'ALL' ? stationFilter : stations?.[0]?.id || '')}
        onSaved={(savedPickup) => {
          if (savedPickup) {
            showNotice(
              'ok',
              `Đã ghi phiếu lấy hàng B2B: ${savedPickup.short_name || savedPickup.company_name} (${Number(savedPickup.amount || 0).toLocaleString('vi-VN')} ₫). Khi chốt ca M16 bấm "Kéo công nợ B2B" sẽ tự lấy vào ca!`
            );
          }
        }}
      />
    </div>
  );
}
