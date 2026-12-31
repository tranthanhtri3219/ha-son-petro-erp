import React, { useState, useMemo } from 'react';
import { useAuth } from '../contexts/AuthContext';
import {
  useData,
  TT99_CHART_OF_ACCOUNTS,
  calculateLoanDaysLeft,
  calculateLoanInterest,
} from '../contexts/DataContext';
import { BANK_FACILITIES } from '../constants/bankFacilities';
import { getTodayVN, toVNDateString } from '../utils/vnDate';
import CurrencyInput from '../components/CurrencyInput';
import ErpProcessHub from '../components/ErpProcessHub';
import VoucherPreviewModal from '../components/VoucherPreviewModal';
import VoucherDetailEditModal from '../components/VoucherDetailEditModal';
import SearchableSelect from '../components/SearchableSelect';
import MisaReportParamBar from '../components/MisaReportParamBar';
import Requests from './Requests';
import {
  parseBankStatementFile,
  downloadStatementTemplateCSV,
  computeAccount113Reconciliation,
} from '../utils/bankStatementReconcileEngine';
import { downloadBankStatementTemplate } from '../utils/excelTemplateGenerator';
import ExcelImportExportBar from '../components/ExcelImportExportBar';
import { nextMonotonicVoucherNo } from '../utils/ledgerGuards';
import {
  computeCashflowStartingCash,
  computeForecastOutflowFromLedger,
} from '../utils/appSafetyGuards';
import { Badge, Button } from '../components/ui/IndustrialUI';
import { getCompanyPaymentAccounts } from '../utils/tt99CustomAccounts';

const BANK_RECEIPT_PRESETS = [
  { id: 'BC_NORMAL', label: 'Thu tiền thường (Giấy Báo Có)', contra: '711', partnerReq: false, desc: 'Nhận tiền chuyển khoản vào tài khoản ngân hàng' },
  { id: 'BC_131', label: 'Thu tiền khách hàng theo hóa đơn (TK 131)', contra: '131', partnerReq: true, desc: 'Thu công nợ khách hàng B2B qua ngân hàng' },
  { id: 'BC_MULTI_B2B', label: 'Thu nhiều khách hàng B2B cùng lúc (TK 131)', contra: '131', partnerReq: false, isMultiB2B: true, desc: 'Thu đồng thời nhiều khách hàng B2B trong một đợt báo có' },
];

const BANK_PAYMENT_PRESETS = [
  { id: 'BN_NORMAL', label: 'Chi tiền thường (Ủy Nhiệm Chi / Báo Nợ)', contra: '642', partnerReq: false, desc: 'Chi chuyển khoản ngân hàng phục vụ hoạt động' },
  { id: 'BN_331', label: 'Trả nợ NCC theo hóa đơn (TK 331)', contra: '331', partnerReq: true, desc: 'Chuyển khoản thanh toán tiền hàng / cước NCC' },
  { id: 'BN_333', label: 'Nộp thuế điện tử (TK 333)', contra: '3331', partnerReq: false, desc: 'Chuyển khoản nộp thuế GTGT / TNDN / môn bài' },
  { id: 'BN_338', label: 'Nộp bảo hiểm xã hội (TK 338x)', contra: '3383', partnerReq: false, desc: 'Chuyển khoản nộp BHXH, BHYT, BHTN' },
  { id: 'BN_334', label: 'Trả lương CBNV qua ngân hàng (TK 334)', contra: '334', partnerReq: false, desc: 'Chi trả lương hàng tháng qua tài khoản ngân hàng' },
];

function isBankAccount(code) {
  const c = String(code || '').trim();
  return c === '1121' || c.startsWith('1121.') || c.startsWith('1121-');
}

const formatVND = (num) => Number(num || 0).toLocaleString('vi-VN');

export default function TreasuryAndLoans({ searchQuery = '', setActiveTab }) {
  const { userProfile } = useAuth();
  const {
    bankLoans = [],
    addBankLoan,
    updateBankLoan,
    deleteBankLoan,
    settleBankLoan,
    creditCustomers = [],
    shiftLogs = [],
    allJournalEntries = [],
    inventoryBatches = [],
    supplierPayments = [],
    purchaseInvoices = [],
    salesInvoices = [],
    unifiedCashflow = {},
    systemConfig,
    stations = [],
    openingBalances = {},
    voucherVault = [],
    partners = [],
    bankReconciledIds = [],
    toggleBankReconcile,
    importBankStatementBatch,
    reconcileBankBatch,
    createCashOrBankVoucher,
  } = useData();

  const roleCode = userProfile?.role_code || 'ACCOUNTANT';
  const isAuthorizedBank = roleCode === 'DIRECTOR' || roleCode === 'ACCOUNTANT';

  const loanUrgentDays = Number(systemConfig?.alertRules?.loanAlertDays?.urgent || 5);
  const loanEarlyDays = Number(systemConfig?.alertRules?.loanAlertDays?.early || 15);

  // Tab điều hướng nội bộ (ErpProcessHub): process | requests_bank | bank_vouchers | bank_reconcile | loans | cashflow_ledger | forecast | ledger_3411
  const [activeSubTab, setActiveSubTab] = useState(() => {
    try {
      const pending = window.sessionStorage?.getItem('hsp_pending_treasury_subtab');
      if (pending) {
        window.sessionStorage.removeItem('hsp_pending_treasury_subtab');
        return pending;
      }
    } catch (err) { /* ignore */ }
    return 'process';
  });
  const [bankVoucherFilter, setBankVoucherFilter] = useState('ALL');
  const [bankVoucherSearch, setBankVoucherSearch] = useState('');
  const [bvDateFrom, setBvDateFrom] = useState('2026-01-01');
  const [bvDateTo, setBvDateTo] = useState('2026-12-31');
  const [bvPartnerFilter, setBvPartnerFilter] = useState('');
  const [previewVoucherData, setPreviewVoucherData] = useState(null);
  const [editVoucherTarget, setEditVoucherTarget] = useState(null);
  const [bankModal, setBankModal] = useState(null);
  const [bankModalError, setBankModalError] = useState('');
  const [isSavingBankVoucher, setIsSavingBankVoucher] = useState(false);
  const [multiB2BRows, setMultiB2BRows] = useState([]);
  const [transferModal, setTransferModal] = useState(null);
  const [transferError, setTransferError] = useState('');

  // Đối chiếu ngân hàng (1121) & Import sao kê (động theo tài khoản thật của doanh nghiệp)
  const [reconcileBankAcc, setReconcileBankAcc] = useState('');
  const [statementClosingInput, setStatementClosingInput] = useState(0);
  const [importedStmtRows, setImportedStmtRows] = useState([]);
  const [selectedStmtIds, setSelectedStmtIds] = useState([]);
  const [stmtFilter, setStmtFilter] = useState('ALL'); // 'ALL' | 'REVIEW' | 'HIGH' | 'IN' | 'OUT' | 'DUP'
  const [stmtMeta, setStmtMeta] = useState(null);
  const [uploadedStmtFile, setUploadedStmtFile] = useState(null);
  const [showColMapper, setShowColMapper] = useState(false);
  const [isPostingStmt, setIsPostingStmt] = useState(false);
  const [showManualStmtPaste, setShowManualStmtPaste] = useState(false);
  const [manualStmtText, setManualStmtText] = useState('');

  // Bộ lọc cho Sổ Dòng Tiền Hợp Nhất (TK 111, 112)
  const [cashflowAccountFilter, setCashflowAccountFilter] = useState('ALL'); // 'ALL' | '111' | '112'
  const [cashflowSourceFilter, setCashflowSourceFilter] = useState('ALL'); // 'ALL' | 'SHIFT_M16' | 'CREDIT_B2B' | 'EXPENSE_OP' | 'BANK_LOAN'
  const [cashflowSearch, setCashflowSearch] = useState('');
  const [cfDateFrom, setCfDateFrom] = useState('2026-01-01');
  const [cfDateTo, setCfDateTo] = useState('2026-12-31');

  // Bộ lọc bảng KUNN
  const [selectedBankFilter, setSelectedBankFilter] = useState('ALL');
  const [selectedStatusFilter, setSelectedStatusFilter] = useState('ACTIVE');
  const [dueTermFilter, setDueTermFilter] = useState('ALL'); // 'ALL' | 'DUE_7' | 'DUE_30'

  // Modal State: Lập KUNN Mới (sinh mã đơn điệu deterministic thay cho Math.random)
  const [showAddModal, setShowAddModal] = useState(false);
  const [newLoanForm, setNewLoanForm] = useState(() => ({
    bank_name: 'ACB',
    contract_no: nextMonotonicVoucherNo({
      voucherType: 'KUNN-ACB',
      voucherDate: getTodayVN(),
      voucherVault: (bankLoans || []).map((l) => ({ voucher_no: l?.contract_no })),
    }).voucherNo,
    disbursement_date: getTodayVN(),
    due_date: toVNDateString(new Date(Date.now() + 90 * 24 * 60 * 60 * 1000)),
    principal_amount: 2000000000,
    interest_rate_yearly: 6.8,
    collateral_note: 'Thế chấp QSDĐ Trạm xăng 01 (Tô Ký) & Bồn bể chứa ngầm',
    purpose_note: 'Thanh toán tiền mua xăng dầu theo lô nhập xe bồn',
  }));

  // Modal State: Tất toán KUNN
  const [settleModalLoan, setSettleModalLoan] = useState(null);
  const [settleBankAcc, setSettleBankAcc] = useState('');
  const [settleSuccessMsg, setSettleSuccessMsg] = useState('');
  const [uiErrorBanner, setUiErrorBanner] = useState('');
  const [confirmDialog, setConfirmDialog] = useState(null);
  const notifyUiError = (msg) => {
    setUiErrorBanner(msg || 'Có lỗi xảy ra.');
    setTimeout(() => setUiErrorBanner(''), 7000);
  };

  // 1. TỔNG HỢP HẠN MỨC TÍN DỤNG THEO TỪNG NGÂN HÀNG (DEFENSIVE)
  const bankStats = useMemo(() => {
    const stats = {
      ACB: {
        facility: BANK_FACILITIES?.ACB || { credit_limit_total: 15e9, collateral_summary: 'BĐS Trạm 01 Tô Ký' },
        limit: BANK_FACILITIES?.ACB?.credit_limit_total || 15e9,
        borrowed: 0,
        activeCount: 0,
        paidCount: 0,
      },
      SHINHAN: {
        facility: BANK_FACILITIES?.SHINHAN || { credit_limit_total: 10e9, collateral_summary: 'QSDĐ Tổng kho Nhà Bè' },
        limit: BANK_FACILITIES?.SHINHAN?.credit_limit_total || 10e9,
        borrowed: 0,
        activeCount: 0,
        paidCount: 0,
      },
      MB: {
        facility: BANK_FACILITIES?.MB || { credit_limit_total: 8e9, collateral_summary: 'Tài sản Trạm 02 Bình Chiểu' },
        limit: BANK_FACILITIES?.MB?.credit_limit_total || 8e9,
        borrowed: 0,
        activeCount: 0,
        paidCount: 0,
      },
    };

    const safeLoans = Array.isArray(bankLoans) ? bankLoans : [];
    safeLoans.forEach((loan) => {
      const bKey = loan?.bank_name;
      if (bKey && stats[bKey]) {
        if (loan.status === 'ACTIVE') {
          stats[bKey].borrowed += Number(loan.principal_amount || 0);
          stats[bKey].activeCount += 1;
        } else {
          stats[bKey].paidCount += 1;
        }
      }
    });

    const totalLimit = Object.values(stats).reduce((acc, curr) => acc + (curr?.limit || 0), 0);
    const totalBorrowed = Object.values(stats).reduce((acc, curr) => acc + (curr?.borrowed || 0), 0);
    const totalAvailable = Math.max(0, totalLimit - totalBorrowed);

    return {
      banks: stats,
      totalLimit,
      totalBorrowed,
      totalAvailable,
      utilizationRate: totalLimit > 0 ? (totalBorrowed / totalLimit) * 100 : 0,
    };
  }, [bankLoans]);

  // 1B. ĐỒNG BỘ SỐ DƯ ĐẦU KỲ & SỔ CÁI NỢ VAY (NHÓM TK 341: 341, 3411, 3412...)
  const loanLedgerSummary = useMemo(() => {
    const accountsArr = Array.isArray(openingBalances?.accounts) ? openingBalances.accounts : [];
    const openingEntries = accountsArr.filter((a) =>
      String(a?.account_code || a?.accountCode || '').trim().startsWith('341')
    );
    // TK 341 là TK nguồn vốn (dư Có): Dư nợ đầu kỳ = Có đầu kỳ - Nợ đầu kỳ
    let opening = openingEntries.reduce(
      (s, a) =>
        s +
        Number(a?.opening_credit ?? a?.creditOpening ?? 0) -
        Number(a?.opening_debit ?? a?.debitOpening ?? 0),
      0
    );
    if (openingEntries.length === 0 && openingBalances && typeof openingBalances === 'object') {
      for (const [k, v] of Object.entries(openingBalances)) {
        if (String(k).trim().startsWith('341') && typeof v === 'number' && Number.isFinite(v)) {
          opening += v;
        }
      }
    }

    const safeJournalEntries = Array.isArray(allJournalEntries) ? allJournalEntries : [];
    let borrowedInPeriod = 0;
    let repaidInPeriod = 0;
    safeJournalEntries.forEach((je) => {
      const deb = String(je?.debit_account || '').trim();
      const cre = String(je?.credit_account || '').trim();
      const amt = Number(je?.amount || 0);
      if (cre.startsWith('341')) borrowedInPeriod += amt;
      if (deb.startsWith('341')) repaidInPeriod += amt;
    });

    const closing = Math.max(0, opening + borrowedInPeriod - repaidInPeriod);
    return {
      opening,
      borrowedInPeriod,
      repaidInPeriod,
      closing,
      accountCodes: Array.from(
        new Set(openingEntries.map((a) => String(a?.account_code || a?.accountCode || '').trim()).filter(Boolean))
      ),
    };
  }, [openingBalances, allJournalEntries]);

  const effectiveTotalBorrowed = Math.max(bankStats.totalBorrowed, loanLedgerSummary.closing);
  const effectiveTotalAvailable = Math.max(0, bankStats.totalLimit - effectiveTotalBorrowed);
  const effectiveUtilizationRate =
    bankStats.totalLimit > 0 ? (effectiveTotalBorrowed / bankStats.totalLimit) * 100 : 0;

  // 2. DANH SÁCH KHẾ ƯỚC NHẬN NỢ ĐƯỢC LỌC (DEFENSIVE)
  const filteredLoans = useMemo(() => {
    const safeLoans = Array.isArray(bankLoans) ? bankLoans : [];
    return safeLoans.filter((loan) => {
      if (!loan) return false;
      // Tìm kiếm văn bản
      if (searchQuery) {
        const q = String(searchQuery).toLowerCase().trim();
        const match =
          loan.contract_no?.toLowerCase().includes(q) ||
          loan.bank_name?.toLowerCase().includes(q) ||
          loan.purpose_note?.toLowerCase().includes(q) ||
          loan.collateral_note?.toLowerCase().includes(q);
        if (!match) return false;
      }

      // Lọc ngân hàng
      if (selectedBankFilter !== 'ALL' && loan.bank_name !== selectedBankFilter) {
        return false;
      }

      // Lọc trạng thái (đồng bộ DB 'SETTLED' và UI 'PAID')
      if (selectedStatusFilter !== 'ALL') {
        const isSettled = ['SETTLED', 'PAID', 'CLOSED'].includes(String(loan.status || '').toUpperCase());
        if (selectedStatusFilter === 'PAID' || selectedStatusFilter === 'SETTLED') {
          if (!isSettled) return false;
        } else if (loan.status !== selectedStatusFilter) {
          return false;
        }
      }

      // Lọc kỳ hạn đáo hạn
      if (dueTermFilter !== 'ALL') {
        const days = typeof calculateLoanDaysLeft === 'function' ? calculateLoanDaysLeft(loan.due_date) : 999;
        if (dueTermFilter === 'DUE_7' && (days > loanUrgentDays || loan.status !== 'ACTIVE')) return false;
        if (dueTermFilter === 'DUE_30' && (days > loanEarlyDays || loan.status !== 'ACTIVE')) return false;
      }

      return true;
    });
  }, [bankLoans, searchQuery, selectedBankFilter, selectedStatusFilter, dueTermFilter]);

  // 2.5 SỔ DÒNG TIỀN REAL-TIME TỪ SỔ CÁI (allJournalEntries + openingBalances) — KHÔNG BỊ TREO SỐ DƯ ĐẦU KỲ
  const liveCashflowLedger = useMemo(() => {
    const accountsArr = Array.isArray(openingBalances?.accounts) ? openingBalances.accounts : [];
    const safeEntries = (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter(
      (je) => je && je.status !== 'CANCELLED' && je.is_cancelled !== true
    );

    if (accountsArr.length === 0 && safeEntries.length === 0 && unifiedCashflow) {
      return unifiedCashflow;
    }

    let open111 = 0;
    let open112 = 0;
    let open131Pos = 0;
    accountsArr.forEach((a) => {
      const code = String(a?.account_code || a?.accountCode || '').trim().toUpperCase();
      const net = Number(a?.opening_debit ?? a?.debitOpening ?? 0) - Number(a?.opening_credit ?? a?.creditOpening ?? 0);
      if (code.startsWith('111')) open111 += net;
      else if (code.startsWith('112')) open112 += net;
      else if (code === '131-POS' || code === '131.POS') open131Pos += net;
    });

    const sortedEntries = [...safeEntries].sort((a, b) => {
      const d = String(a?.entry_date || a?.date || '').localeCompare(String(b?.entry_date || b?.date || ''));
      if (d !== 0) return d;
      const v = String(a?.voucher_no || '').localeCompare(String(b?.voucher_no || ''));
      if (v !== 0) return v;
      return String(a?.id || '').localeCompare(String(b?.id || ''));
    });

    let running111 = open111;
    let running112 = open112;
    let running131Pos = open131Pos;
    const chronoTxs = [];

    const classifySource = (je, dr, cr) => {
      const src = String(je?.source_module || '').toUpperCase();
      const vNo = String(je?.voucher_no || '').toUpperCase();
      if (dr.startsWith('341') || cr.startsWith('341') || dr.startsWith('635') || cr.startsWith('515')) {
        return { source_module: 'BANK_LOAN', source_label: 'Vay & Tài chính NH' };
      }
      if (dr.startsWith('131') || cr.startsWith('131')) {
        return { source_module: 'CREDIT_B2B', source_label: 'Thu nợ B2B / Khách hàng' };
      }
      if (src.includes('M16') || vNo.includes('M16') || cr.startsWith('511')) {
        return { source_module: 'SHIFT_M16', source_label: 'Bán hàng M16' };
      }
      return { source_module: 'EXPENSE_OP', source_label: je?.source_module || 'Thu chi vận hành' };
    };

    sortedEntries.forEach((je, idx) => {
      const dr = String(je?.debit_account || '').trim();
      const cr = String(je?.credit_account || '').trim();
      const amt = Number(je?.amount || 0);
      if (!amt) return;

      const drUp = dr.toUpperCase();
      const crUp = cr.toUpperCase();
      if (drUp === '131-POS' || drUp === '131.POS') running131Pos += amt;
      if (crUp === '131-POS' || crUp === '131.POS') running131Pos -= amt;

      const meta = classifySource(je, dr, cr);
      const baseRow = {
        date: je?.entry_date || je?.date || '',
        voucher_no: je?.voucher_no || '-',
        description: je?.description || je?.reason || '',
        station_code: je?.station_code || 'VP',
        ...meta,
      };

      if (dr.startsWith('111') || dr.startsWith('112')) {
        if (dr.startsWith('111')) running111 += amt;
        else running112 += amt;
        chronoTxs.push({
          ...baseRow,
          id: `${je?.id || idx}-in`,
          account_code: dr,
          contra_account: cr,
          inflow: amt,
          outflow: 0,
          running111,
          running112,
          runningTotal: running111 + running112,
        });
      }

      if (cr.startsWith('111') || cr.startsWith('112')) {
        if (cr.startsWith('111')) running111 -= amt;
        else running112 -= amt;
        chronoTxs.push({
          ...baseRow,
          id: `${je?.id || idx}-out`,
          account_code: cr,
          contra_account: dr,
          inflow: 0,
          outflow: amt,
          running111,
          running112,
          runningTotal: running111 + running112,
        });
      }
    });

    return {
      balance111: running111,
      balance112: running112,
      balance131Pos: running131Pos,
      opening111: open111,
      opening112: open112,
      transactions: chronoTxs.reverse(),
    };
  }, [openingBalances, allJournalEntries, unifiedCashflow]);

  // 3. TÍNH TOÁN DỰ BÁO DÒNG TIỀN 14 NGÀY TỚI (CASHFLOW FORECAST - DEFENSIVE)
  const cashflowForecast = useMemo(() => {
    const safeJournalEntries = Array.isArray(allJournalEntries) ? allJournalEntries : [];
    const safeCreditCustomers = Array.isArray(creditCustomers) ? creditCustomers : [];
    const safeShiftLogs = Array.isArray(shiftLogs) ? shiftLogs : [];
    const safeBankLoans = Array.isArray(bankLoans) ? bankLoans : [];

    // 3.1 Nguồn Tiền Hiện Tại (Đồng bộ trực tiếp từ liveCashflowLedger — KHÔNG gán số giả):
    const cashStart = computeCashflowStartingCash(liveCashflowLedger);
    const cashInSafe1111 = cashStart.balance111;
    const bankCash1121 = cashStart.balance112;
    const startingCash = cashStart.startingCash ?? 0;

    // 3.2 Thu Hồi Nợ Khách Hàng B2B Dự Kiến 14 Ngày:
    const totalB2BDebt = safeCreditCustomers.reduce((sum, c) => sum + Number(c?.current_debt || 0), 0);
    const expectedB2BCollections14Days = Math.round(totalB2BDebt * 0.45); // Dự kiến thu 45%

    // 3.3 Doanh Thu Bán Lẻ Dự Kiến 14 Ngày:
    const recentShifts = safeShiftLogs.slice(0, 14);
    const avgDailyRetailRev =
      recentShifts.length > 0
        ? Math.round(
            recentShifts.reduce((acc, s) => acc + Number(s?.total_amount_vnd || s?.cash_handed_over || 0), 0) /
              recentShifts.length
          )
        : 0;
    const expectedRetailRev14Days = avgDailyRetailRev * 14;

    const totalInflow14Days = expectedB2BCollections14Days + expectedRetailRev14Days;
    const totalAvailableResources = startingCash + totalInflow14Days;

    // 3.4 Dòng Tiền Ra Trong 14 Ngày & Lịch Trình (Tính từ 331 / hóa đơn / sổ cái thực tế — KHÔNG dùng hằng số 1.25B/180M):
    const outflowForecast = computeForecastOutflowFromLedger({
      purchaseInvoices,
      allJournalEntries: safeJournalEntries,
      openingBalances,
      bankLoans: safeBankLoans,
      calculateLoanInterest,
      totalAvailableResources,
      startingCash,
      avgDailyRetailRev,
      expectedB2BCollections14Days,
      baseDate: new Date(),
      toDateString: toVNDateString,
    });

    return {
      startingCash,
      cashInSafe1111,
      bankCash1121,
      expectedB2BCollections14Days,
      expectedRetailRev14Days,
      totalInflow14Days,
      totalAvailableResources,
      ...outflowForecast,
    };
  }, [bankLoans, creditCustomers, shiftLogs, allJournalEntries, purchaseInvoices, openingBalances, liveCashflowLedger]);

  // 4. DANH SÁCH BÚT TOÁN KẾ TOÁN NHÓM TK 341 (341 / 3411 / 3412) TỪ SỔ CÁI (DEFENSIVE)
  const tk3411Entries = useMemo(() => {
    const safeJournalEntries = Array.isArray(allJournalEntries) ? allJournalEntries : [];
    return safeJournalEntries.filter(
      (je) =>
        String(je?.debit_account || '').trim().startsWith('341') ||
        String(je?.credit_account || '').trim().startsWith('341')
    );
  }, [allJournalEntries]);

  // Lọc danh sách giao dịch Sổ Dòng Tiền Hợp Nhất (TK 111, 112)
  const filteredCashflowTxs = useMemo(() => {
    const list = Array.isArray(liveCashflowLedger?.transactions) ? liveCashflowLedger.transactions : [];
    const term = (cashflowSearch || searchQuery || '').trim().toLowerCase();

    return list.filter((t) => {
      // 0. Lọc theo khoảng ngày MISA
      const d = String(t?.date || t?.entry_date || t?.voucher_date || '').slice(0, 10);
      if (cfDateFrom && d && d < cfDateFrom) return false;
      if (cfDateTo && d && d > cfDateTo) return false;
      // 1. Lọc theo Tài khoản
      if (cashflowAccountFilter !== 'ALL') {
        if (!t?.account_code || !String(t.account_code).startsWith(cashflowAccountFilter)) {
          return false;
        }
      }
      // 2. Lọc theo Nguồn phát sinh
      if (cashflowSourceFilter !== 'ALL') {
        if (t?.source_module !== cashflowSourceFilter) return false;
      }
      // 3. Tìm kiếm chuỗi
      if (term) {
        const matchVoucher = String(t?.voucher_no || '').toLowerCase().includes(term);
        const matchDesc = String(t?.description || '').toLowerCase().includes(term);
        const matchStation = String(t?.station_code || '').toLowerCase().includes(term);
        const matchAcc = String(t?.account_code || '').toLowerCase().includes(term);
        const matchSource = String(t?.source_label || '').toLowerCase().includes(term);
        if (!matchVoucher && !matchDesc && !matchStation && !matchAcc && !matchSource) return false;
      }
      return true;
    });
  }, [liveCashflowLedger?.transactions, cashflowAccountFilter, cashflowSourceFilter, cashflowSearch, searchQuery, cfDateFrom, cfDateTo]);

  // Thống kê nhanh theo bộ lọc Sổ Dòng Tiền
  const cashflowStats = useMemo(() => {
    const totalIn = filteredCashflowTxs.reduce((s, t) => s + Number(t?.inflow || 0), 0);
    const totalOut = filteredCashflowTxs.reduce((s, t) => s + Number(t?.outflow || 0), 0);
    return {
      totalIn,
      totalOut,
      net: totalIn - totalOut,
      count: filteredCashflowTxs.length,
    };
  }, [filteredCashflowTxs]);

  // Danh sách tài khoản ngân hàng 1121 & quỹ 1111 cho Chuyển tiền nội bộ
  const bankAccountsList = useMemo(() => {
    const fromCfg = systemConfig?.bankingAndCredit?.bankAccounts || systemConfig?.companyLegal?.bankAccounts || [];
    const base = Array.isArray(fromCfg) && fromCfg.length > 0
      ? fromCfg.map((b) => ({
          code: b.sub_account || `1121-${b.bank_code || 'MB'}`,
          label: `${b.sub_account || '1121'} — ${b.bank_name || b.account_no || 'Ngân hàng'}`,
          account_no: String(b.account_no || b.accountNumber || '').trim(),
          bank_name: b.bank_name || '',
        }))
      : [
          { code: '1121-MB', label: '1121-MB — Ngân hàng Quân Đội (MB)', account_no: '' },
          { code: '1121-ACB', label: '1121-ACB — Ngân hàng Á Châu (ACB)', account_no: '' },
          { code: '1121-SHB', label: '1121-SHB — Shinhan Bank', account_no: '' },
        ];
    return base;
  }, [systemConfig]);

  const cashSafesList = useMemo(() => {
    const stList = (Array.isArray(stations) ? stations : []).map((s) => {
      const suffix = String(s.station_code || s.code || `CH0${s.id}`).replace(/^HSP-/i, '');
      return { code: `1111-${suffix}`, label: `1111-${suffix} — Két ${s.station_name || suffix}` };
    });
    return [{ code: '1111-VP', label: '1111-VP — Quỹ Văn phòng' }, ...stList];
  }, [stations]);

  const allTransferAccounts = useMemo(() => [...cashSafesList, ...bankAccountsList], [cashSafesList, bankAccountsList]);

  const combinedPartners = useMemo(() => {
    const list = [];
    const seen = new Set();
    const pushItem = (name, taxCode, typeLabel) => {
      const clean = String(name || '').trim();
      if (!clean) return;
      const k = `${clean.toUpperCase()}_${taxCode || ''}`;
      if (seen.has(k)) return;
      seen.add(k);
      list.push({ name: clean, taxCode: taxCode || '', typeLabel });
    };
    (partners || []).forEach((p) => pushItem(p.name || p.partner_name, p.tax_code, p.role_type || 'Đối tác'));
    (creditCustomers || []).forEach((c) => pushItem(c.company_name, c.tax_code, 'KH B2B', c));
    return list;
  }, [partners, creditCustomers]);

  const partnerNameById = useMemo(() => {
    const m = new Map();
    (Array.isArray(partners) ? partners : []).forEach((p) => {
      if (p?.id) {
        m.set(String(p.id), p.partner_name || p.full_name || p.name || p.company_name || p.partner_code || '');
      }
    });
    return m;
  }, [partners]);

  // Danh sách chứng từ Tiền gửi (1121) hợp nhất từ voucherVault & allJournalEntries
  const bankVouchersList = useMemo(() => {
    const vaultMap = new Map();
    (Array.isArray(voucherVault) ? voucherVault : []).forEach((v) => {
      if (!isBankAccount(v.debit_account) && !isBankAccount(v.credit_account)) return;
      vaultMap.set(String(v.voucher_no || v.id).trim().toUpperCase(), v);
    });

    const rows = [];
    const seenNos = new Set();
    (Array.isArray(allJournalEntries) ? allJournalEntries : []).forEach((je) => {
      if (!isBankAccount(je.debit_account) && !isBankAccount(je.credit_account)) return;
      const key = String(je.voucher_no || je.id).trim().toUpperCase();
      const fromVault = vaultMap.get(key);
      const isReceipt = isBankAccount(je.debit_account);
      const vType = je.voucher_type || fromVault?.voucher_type || (isReceipt ? 'BC' : 'BN');
      const isAuto =
        je.is_auto !== false &&
        je.source_module !== 'Tiền gửi Ngân hàng (1121)' &&
        je.source_module !== 'Chuyển tiền nội bộ (1111/1121)';

      const resolvedPartner =
        (je.partner_id && partnerNameById.get(String(je.partner_id))) ||
        (fromVault?.partner_name && fromVault.partner_name !== 'Giao dịch ngân hàng' ? fromVault.partner_name : '') ||
        je.partner_name ||
        '—';

      seenNos.add(key);
      rows.push({
        id: fromVault?.id || je.id,
        voucher_id: je.voucher_id || fromVault?.voucher_id || null,
        voucher_no: fromVault?.voucher_no || je.voucher_no || je.id,
        voucher_type: vType,
        voucher_date: fromVault?.voucher_date || je.entry_date || getTodayVN(),
        station_id: fromVault?.station_id || je.station_code || 'VP',
        partner_id: je.partner_id || fromVault?.partner_id || null,
        partner_name: resolvedPartner,
        partner_tax_code: fromVault?.partner_tax_code || '',
        reason: fromVault?.reason || je.description || '',
        debit_account: je.debit_account,
        credit_account: je.credit_account,
        amount: Number(je.amount || fromVault?.amount || 0),
        attached_image_urls: fromVault?.attached_image_urls || [],
        is_auto: isAuto,
        source_module: je.source_module || (isAuto ? 'Tự động (Sao kê / QR / KUNN)' : 'Tiền gửi Ngân hàng (1121)'),
      });
    });

    vaultMap.forEach((v, k) => {
      if (!seenNos.has(k)) {
        rows.push({
          ...v,
          voucher_id: v.voucher_id || null,
          voucher_date: v.voucher_date || getTodayVN(),
          is_auto: Boolean(v.source_ref_id && v.source_ref_id !== 'MANUAL_BANK' && v.source_ref_id !== 'INTERNAL_TRANSFER'),
          source_module: 'Kho chứng từ',
        });
      }
    });

    return rows.sort((a, b) => String(b.voucher_date || '').localeCompare(String(a.voucher_date || '')));
  }, [voucherVault, allJournalEntries, partnerNameById]);

  const filteredBankVouchers = useMemo(() => {
    const q = bankVoucherSearch.trim().toLowerCase();
    return bankVouchersList.filter((v) => {
      const d = String(v.voucher_date || '').slice(0, 10);
      if (bvDateFrom && d && d < bvDateFrom) return false;
      if (bvDateTo && d && d > bvDateTo) return false;
      if (bvPartnerFilter && String(v.partner_id || '') !== String(bvPartnerFilter)) return false;
      if (bankVoucherFilter !== 'ALL') {
        const matchesAcc =
          v.debit_account === bankVoucherFilter ||
          v.credit_account === bankVoucherFilter ||
          ((v.debit_account === '1121' || v.credit_account === '1121') && bankVoucherFilter === (bankAccountsList[0]?.code || '1121-MB'));
        if (!matchesAcc) return false;
      }
      if (q) {
        const text = `${v.voucher_no} ${v.partner_name} ${v.reason} ${v.debit_account} ${v.credit_account}`.toLowerCase();
        if (!text.includes(q)) return false;
      }
      return true;
    });
  }, [bankVouchersList, bankVoucherFilter, bankVoucherSearch, bvDateFrom, bvDateTo, bvPartnerFilter, bankAccountsList]);

  // Số dư từng TK ngân hàng (S08-DN)
  const perBankBalances = useMemo(() => {
    const accountsArr = Array.isArray(openingBalances?.accounts) ? openingBalances.accounts : [];
    return bankAccountsList.map((b) => {
      const openVal = accountsArr
        .filter((a) => String(a.account_code || a.accountCode || '').trim() === b.code)
        .reduce((s, a) => s + Number(a.opening_debit ?? a.debitOpening ?? 0) - Number(a.opening_credit ?? a.creditOpening ?? 0), 0);

      let inAmt = 0;
      let outAmt = 0;
      (Array.isArray(allJournalEntries) ? allJournalEntries : []).forEach((e) => {
        if (!e || e.status === 'CANCELLED' || e.is_cancelled === true) return;
        if (e.debit_account === b.code) inAmt += Number(e.amount || 0);
        if (e.credit_account === b.code) outAmt += Number(e.amount || 0);
      });
      return {
        ...b,
        opening: openVal,
        inAmount: inAmt,
        outAmount: outAmt,
        closing: openVal + inAmt - outAmt,
      };
    });
  }, [bankAccountsList, openingBalances, allJournalEntries]);

  // Tài khoản ngân hàng đang chọn đối chiếu (luôn đồng bộ với danh sách thật, không gán cứng)
  const activeReconcileBankRow = useMemo(() => {
    if (!Array.isArray(perBankBalances) || perBankBalances.length === 0) return null;
    return perBankBalances.find((b) => b.code === reconcileBankAcc) || perBankBalances[0];
  }, [perBankBalances, reconcileBankAcc]);

  const effectiveReconcileBankAcc = activeReconcileBankRow?.code || bankAccountsList[0]?.code || '1121';
  const effectiveSettleBankAcc = settleBankAcc || bankAccountsList[0]?.code || '1121';

  const bankReconcileLedgerRows = useMemo(() => {
    return (Array.isArray(allJournalEntries) ? allJournalEntries : [])
      .filter(
        (e) =>
          e.debit_account === effectiveReconcileBankAcc ||
          e.credit_account === effectiveReconcileBankAcc
      )
      .sort((a, b) => String(b.entry_date || '').localeCompare(String(a.entry_date || '')));
  }, [allJournalEntries, effectiveReconcileBankAcc]);

  const openBankVoucherModal = (voucherType, presetId = null, prefill = null) => {
    setBankModalError('');
    const presets = voucherType === 'BC' ? BANK_RECEIPT_PRESETS : BANK_PAYMENT_PRESETS;
    const preset = presets.find((p) => p.id === presetId) || presets[0];

    if (preset?.isMultiB2B) {
      const debtCustomers = (creditCustomers || []).map((c) => ({
        customer_id: c.id,
        company_name: c.company_name,
        tax_code: c.tax_code || '',
        current_debt: Number(c.current_debt || 0),
        selected: Number(c.current_debt || 0) > 0,
        pay_amount: Number(c.current_debt || 0),
      }));
      setMultiB2BRows(debtCustomers);
    } else {
      setMultiB2BRows([]);
    }

    setBankModal({
      voucher_type: voucherType,
      presetId: preset.id,
      isMultiB2B: Boolean(preset.isMultiB2B),
      voucher_date: prefill?.voucher_date || getTodayVN(),
      bank_account: prefill?.bank_account || bankAccountsList[0]?.code || '1121.VCB',
      contra_account: prefill?.contra_account || preset.contra,
      partner_name: prefill?.partner_name || '',
      partner_tax_code: prefill?.partner_tax_code || '',
      amount: Number(prefill?.amount || 0),
      reason: prefill?.reason || preset.desc,
      attached_docs_note: prefill?.attached_docs_note || 'Chứng từ ngân hàng đính kèm',
      attached_image_urls: prefill?.attached_image_urls || [],
      request_id: prefill?.request_id || null,
      is_tax_valid: prefill?.is_tax_valid !== undefined ? prefill.is_tax_valid : true,
    });
  };

  const handleCreateBankVoucherFromRequest = (req) => {
    const isSupplier = String(req.title || '').toLowerCase().includes('nhập') || String(req.title || '').toLowerCase().includes('ncc');
    const isPayroll = String(req.title || '').toLowerCase().includes('lương');
    const debitAcc = req.request_type === 'ADVANCE' ? '141' : isPayroll ? '334' : isSupplier ? '331' : req.station_id ? '641' : '642';

    openBankVoucherModal('BN', isSupplier ? 'BN_331' : isPayroll ? 'BN_334' : 'BN_NORMAL', {
      voucher_date: getTodayVN(),
      bank_account: bankAccountsList[0]?.code || '1121.VCB',
      contra_account: debitAcc,
      partner_name: req.beneficiary_info || req.requester_name || '',
      amount: Number(req.amount || 0),
      reason: `${req.title} (UNC theo đề nghị ${req.request_code})`,
      attached_docs_note: `Đề nghị ${req.request_code} đã duyệt`,
      attached_image_urls: req.attachment_url ? [req.attachment_url] : [],
      request_id: req.id,
      is_tax_valid: req.is_tax_valid !== undefined ? Boolean(req.is_tax_valid) : true,
    });
  };

  const handleSaveBankVoucher = async (e) => {
    e.preventDefault();
    if (!bankModal || isSavingBankVoucher) return;
    setBankModalError('');

    if (bankModal.isMultiB2B) {
      const picked = multiB2BRows.filter((r) => r.selected && Number(r.pay_amount || 0) > 0);
      if (picked.length === 0) {
        setBankModalError('Vui lòng chọn ít nhất 1 khách hàng B2B có số tiền thu > 0!');
        return;
      }
      setIsSavingBankVoucher(true);
      let okCount = 0;
      for (const row of picked) {
        const res = await createCashOrBankVoucher(
          {
            voucher_type: 'BC',
            voucher_date: bankModal.voucher_date,
            station_id: 'VP',
            partner_name: row.company_name,
            partner_tax_code: row.tax_code,
            reason: `Thu tiền công nợ B2B (${row.company_name}) qua ${bankModal.bank_account}`,
            debit_account: bankModal.bank_account,
            credit_account: '131',
            amount: row.pay_amount,
            source_ref_id: 'MANUAL_BANK',
          },
          userProfile
        );
        if (res?.success) okCount++;
      }
      setIsSavingBankVoucher(false);
      setSettleSuccessMsg(`✓ Đã hạch toán ${okCount} Giấy Báo Có thu tiền khách hàng B2B vào ${bankModal.bank_account}!`);
      setTimeout(() => setSettleSuccessMsg(''), 5000);
      setBankModal(null);
      setActiveSubTab('bank_vouchers');
      return;
    }

    const isReceipt = bankModal.voucher_type === 'BC';
    const debitAcc = isReceipt ? bankModal.bank_account : bankModal.contra_account;
    const creditAcc = isReceipt ? bankModal.contra_account : bankModal.bank_account;

    const needsPartner =
      debitAcc.startsWith('131') ||
      debitAcc.startsWith('331') ||
      creditAcc.startsWith('131') ||
      creditAcc.startsWith('331');
    if (needsPartner && !String(bankModal.partner_name || '').trim()) {
      setBankModalError('Bắt buộc chọn Đối tượng (Khách hàng / NCC) khi hạch toán TK 131 hoặc 331!');
      return;
    }

    setIsSavingBankVoucher(true);
    const res = await createCashOrBankVoucher(
      {
        voucher_type: bankModal.voucher_type,
        voucher_date: bankModal.voucher_date,
        station_id: 'VP',
        partner_name: bankModal.partner_name || 'Giao dịch ngân hàng',
        partner_tax_code: bankModal.partner_tax_code || '',
        reason: bankModal.reason,
        debit_account: debitAcc,
        credit_account: creditAcc,
        amount: bankModal.amount,
        attached_docs_note: bankModal.attached_docs_note,
        attached_image_urls: bankModal.attached_image_urls,
        request_id: bankModal.request_id,
        is_tax_valid: bankModal.is_tax_valid,
        source_ref_id: bankModal.request_id ? String(bankModal.request_id) : 'MANUAL_BANK',
      },
      userProfile
    );
    setIsSavingBankVoucher(false);

    if (!res?.success) {
      setBankModalError(res?.error || 'Lỗi lưu chứng từ ngân hàng!');
      return;
    }

    setSettleSuccessMsg(`✓ Đã ghi sổ chứng từ ${res.voucher_no} (${debitAcc} / ${creditAcc})!`);
    setTimeout(() => setSettleSuccessMsg(''), 5000);
    setBankModal(null);
    setActiveSubTab('bank_vouchers');
  };

  // Nghiệp vụ Chuyển tiền nội bộ 1 chứng từ duy nhất (chống ghi trùng)
  const openInternalTransferModal = (defaultFrom = '1111-VP', defaultTo = bankAccountsList[0]?.code || '1121') => {
    setTransferError('');
    setTransferModal({
      voucher_date: getTodayVN(),
      from_account: defaultFrom,
      to_account: defaultTo,
      amount: 0,
      reason: `Chuyển tiền nội bộ từ ${defaultFrom} sang ${defaultTo}`,
    });
  };

  const handleSaveInternalTransfer = async (e) => {
    e.preventDefault();
    if (!transferModal) return;
    setTransferError('');
    if (transferModal.from_account === transferModal.to_account) {
      setTransferError('Tài khoản nguồn và Tài khoản đích không được trùng nhau!');
      return;
    }
    if (Number(transferModal.amount || 0) <= 0) {
      setTransferError('Số tiền chuyển nội bộ phải lớn hơn 0!');
      return;
    }
    const vType = isBankAccount(transferModal.to_account) ? 'BC' : 'PT';
    const res = await createCashOrBankVoucher(
      {
        voucher_type: vType,
        voucher_date: transferModal.voucher_date,
        station_id: 'VP',
        partner_name: `Chuyển nội bộ (${transferModal.from_account} -> ${transferModal.to_account})`,
        reason: transferModal.reason || `Chuyển tiền nội bộ từ ${transferModal.from_account} sang ${transferModal.to_account}`,
        debit_account: transferModal.to_account,
        credit_account: transferModal.from_account,
        amount: transferModal.amount,
        is_internal_transfer: true,
        source_ref_id: 'INTERNAL_TRANSFER',
      },
      userProfile
    );
    if (!res?.success) {
      setTransferError(res?.error || 'Lỗi hạch toán chuyển tiền nội bộ!');
      return;
    }
    setSettleSuccessMsg(
      `✓ Đã tạo DUY NHẤT 1 chứng từ chuyển tiền nội bộ ${res.voucher_no}: Nợ ${transferModal.to_account} / Có ${transferModal.from_account} (${formatVND(transferModal.amount)} ₫)!`
    );
    setTimeout(() => setSettleSuccessMsg(''), 6000);
    setTransferModal(null);
    setActiveSubTab('bank_vouchers');
  };

  const stmtAccountOptions = useMemo(() => {
    const companyPay = getCompanyPaymentAccounts(systemConfig, stations, openingBalances);
    const baseAccounts = [
      ...bankAccountsList.map((b) => ({ code: b.code, label: `${b.code} — ${b.bank_name || 'Ngân hàng'}` })),
      ...companyPay.bankAccounts.map((b) => ({ code: b.code, label: b.label })),
      ...cashSafesList.map((c) => ({ code: c.code, label: c.label })),
      ...companyPay.cashSafes.map((c) => ({ code: c.code, label: c.label })),
      ...companyPay.customPayablesAndAdvances.map((a) => ({ code: a.code, label: a.label })),
      { code: '113', label: '113 — Tiền đang chuyển (Nội bộ)' },
      { code: '131', label: '131 — Phải thu khách hàng' },
      { code: '131-POS', label: '131-POS — Quẹt thẻ POS chờ về' },
      { code: '331', label: '331 — Phải trả nhà cung cấp' },
      { code: '1388', label: '1388 — Phải thu khác / Cổ đông rút / BCC' },
      { code: '3388', label: '3388 — Phải trả khác / Cổ đông nộp / BCC' },
      { code: '141', label: '141 — Tạm ứng nhân viên' },
      { code: '334', label: '334 — Phải trả người lao động (Lương/Thưởng)' },
      { code: '3331', label: '3331 — Thuế GTGT phải nộp' },
      { code: '3334', label: '3334 — Thuế TNDN phải nộp' },
      { code: '3338', label: '3338 — Thuế BVMT / Thuế khác' },
      { code: '3339', label: '3339 — Phí, lệ phí & nộp NSNN' },
      { code: '3383', label: '3383 — Bảo hiểm xã hội (BHXH)' },
      { code: '3384', label: '3384 — Bảo hiểm y tế (BHYT)' },
      { code: '3386', label: '3386 — Bảo hiểm thất nghiệp (BHTN)' },
      { code: '3411', label: '3411 — Vay ngân hàng (Gốc vay)' },
      { code: '515', label: '515 — Doanh thu tài chính (Lãi tiền gửi)' },
      { code: '635', label: '635 — Chi phí tài chính (Lãi vay NH)' },
      { code: '641', label: '641 — Chi phí bán hàng' },
      { code: '6427', label: '6427 — Chi phí dịch vụ mua ngoài (Phí NH, điện...)' },
      { code: '6428', label: '6428 — Chi phí bằng tiền khác' },
      { code: '1281', label: '1281 — Tiền gửi có kỳ hạn / Sổ tiết kiệm' },
      { code: '1561', label: '1561 — Hàng hóa (Xăng dầu)' },
      { code: '211', label: '211 — Tài sản cố định hữu hình' },
      { code: '242', label: '242 — Chi phí trả trước' },
      { code: '4111', label: '4111 — Vốn góp chủ sở hữu' },
      { code: '711', label: '711 — Thu nhập khác' },
      { code: '811', label: '811 — Chi phí khác' },
    ];
    const seen = new Set();
    return baseAccounts.filter((item) => {
      if (!item.code || seen.has(item.code)) return false;
      seen.add(item.code);
      return true;
    });
  }, [bankAccountsList, cashSafesList, systemConfig, stations, openingBalances]);

  const searchableStmtAccountOptions = useMemo(
    () =>
      stmtAccountOptions.map((opt) => ({
        value: opt.code,
        label: opt.label,
        keywords: `${opt.code} ${opt.label}`,
      })),
    [stmtAccountOptions]
  );

  const partnerSelectOptions = useMemo(() => {
    const list = (Array.isArray(partners) ? partners : [])
      .filter((p) => p && (p.id || p.partner_code || p.code))
      .map((p) => {
        const code = String(p.partner_code || p.code || '').trim();
        const name = String(p.partner_name || p.full_name || p.name || p.company_name || code).trim();
        const tax = String(p.tax_code || '').trim();
        const isRetail = code.toUpperCase() === 'KHACH_LE' || name.toUpperCase().includes('KHÁCH LẺ');
        return {
          id: p.id,
          code,
          name,
          tax,
          isRetail,
          label: isRetail ? `${code || 'KHACH_LE'} — ${name}` : `${name}${tax ? ` (${tax})` : ''}`,
        };
      });
    return list.sort((a, b) => {
      if (a.isRetail && !b.isRetail) return -1;
      if (!a.isRetail && b.isRetail) return 1;
      return a.name.localeCompare(b.name, 'vi');
    });
  }, [partners]);

  const searchablePartnerOptions = useMemo(
    () =>
      partnerSelectOptions.map((opt) => ({
        value: String(opt.id || ''),
        label: opt.label,
        sublabel: opt.tax || opt.code || '',
        keywords: `${opt.name} ${opt.tax} ${opt.code}`,
      })),
    [partnerSelectOptions]
  );

  const stmtStats = useMemo(() => {
    const rows = Array.isArray(importedStmtRows) ? importedStmtRows : [];
    const selectedSet = new Set(selectedStmtIds);
    let reviewCount = 0;
    let highCount = 0;
    let internal113Count = 0;
    let inCount = 0;
    let outCount = 0;
    let dupCount = 0;
    let selectedInflow = 0;
    let selectedOutflow = 0;
    let missingPartnerCount = 0;

    rows.forEach((r) => {
      if (r.isDuplicate) dupCount += 1;
      else if (r.isInternalTransfer) internal113Count += 1;
      else if (r.confidence === 'HIGH') highCount += 1;
      else reviewCount += 1;
      if (r.inflow > 0) inCount += 1;
      if (r.outflow > 0) outCount += 1;
      if (selectedSet.has(r.id)) {
        selectedInflow += Number(r.inflow || 0);
        selectedOutflow += Number(r.outflow || 0);
        const needsPartner =
          String(r.suggestedDebit || '').startsWith('131') ||
          String(r.suggestedDebit || '').startsWith('331') ||
          String(r.suggestedCredit || '').startsWith('131') ||
          String(r.suggestedCredit || '').startsWith('331');
        if (needsPartner && !r.partnerId) missingPartnerCount += 1;
      }
    });

    return {
      total: rows.length,
      unpostedCount: rows.length - dupCount,
      reviewCount,
      highCount,
      internal113Count,
      inCount,
      outCount,
      dupCount,
      selectedInflow,
      selectedOutflow,
      missingPartnerCount,
    };
  }, [importedStmtRows, selectedStmtIds]);

  const recon113 = useMemo(() => {
    const selectedSet = new Set(selectedStmtIds);
    const pendingSelected = (Array.isArray(importedStmtRows) ? importedStmtRows : []).filter((r) =>
      selectedSet.has(r.id)
    );
    return computeAccount113Reconciliation(allJournalEntries, pendingSelected);
  }, [allJournalEntries, importedStmtRows, selectedStmtIds]);

  const filteredImportedStmtRows = useMemo(() => {
    const rows = Array.isArray(importedStmtRows) ? importedStmtRows : [];
    const sortUnpostedFirst = (list) =>
      [...list].sort((a, b) => Number(Boolean(a.isDuplicate)) - Number(Boolean(b.isDuplicate)));
    if (stmtFilter === 'UNPOSTED') return rows.filter((r) => !r.isDuplicate);
    if (stmtFilter === 'REVIEW') return rows.filter((r) => !r.isDuplicate && !r.isInternalTransfer && r.confidence !== 'HIGH');
    if (stmtFilter === 'INTERNAL') return rows.filter((r) => !r.isDuplicate && r.isInternalTransfer);
    if (stmtFilter === 'HIGH') return rows.filter((r) => !r.isDuplicate && !r.isInternalTransfer && r.confidence === 'HIGH');
    if (stmtFilter === 'IN') return sortUnpostedFirst(rows.filter((r) => Number(r.inflow || 0) > 0));
    if (stmtFilter === 'OUT') return sortUnpostedFirst(rows.filter((r) => Number(r.outflow || 0) > 0));
    if (stmtFilter === 'DUP') return rows.filter((r) => r.isDuplicate);
    return sortUnpostedFirst(rows);
  }, [importedStmtRows, stmtFilter]);

  const runParseStatement = (rawData, fileName, overrides = null, preferredBankAcc = null) => {
    const baseCtx = {
      partners,
      creditCustomers,
      stations,
      purchaseInvoices,
      salesInvoices,
      allJournalEntries,
      companyLegal: systemConfig?.companyLegal || null,
      bankAccountsList,
    };

    let targetAcc = preferredBankAcc || effectiveReconcileBankAcc;
    let res = parseBankStatementFile(rawData, fileName, targetAcc, baseCtx, overrides);

    if (!overrides && res.success && res.detectedBank?.code) {
      const bankCode = res.detectedBank.code.toUpperCase();
      const curUpper = String(targetAcc || '').toUpperCase();
      const currentAlreadyMatchesBank =
        curUpper.includes(bankCode) || (bankCode === 'SHINHAN' && curUpper.includes('SHB'));
      if (!currentAlreadyMatchesBank) {
        const matchedBank = perBankBalances.find((b) => {
          const c = String(b.code || '').toUpperCase();
          const l = String(b.label || '').toUpperCase();
          return (
            c === String(res.detectedBank.accountCode || '').toUpperCase() ||
            c.includes(bankCode) ||
            l.includes(bankCode) ||
            (bankCode === 'SHINHAN' && (c.includes('SHB') || l.includes('SHINHAN')))
          );
        });
        if (matchedBank && matchedBank.code !== targetAcc) {
          targetAcc = matchedBank.code;
          setReconcileBankAcc(matchedBank.code);
          res = parseBankStatementFile(rawData, fileName, targetAcc, baseCtx, overrides);
        }
      }
    }

    if (res.success && Array.isArray(res.items) && res.items.length > 0) {
      const sortedItems = [...res.items].sort(
        (a, b) => Number(Boolean(a.isDuplicate)) - Number(Boolean(b.isDuplicate))
      );
      const unpostedNum = sortedItems.filter((it) => !it.isDuplicate).length;
      setImportedStmtRows(sortedItems);
      // Mặc định chỉ hiển thị các dòng CHƯA HẠCH TOÁN (tự ẩn các dòng trùng đã ghi sổ) để kế toán duyệt ngay!
      setStmtFilter(unpostedNum > 0 ? 'UNPOSTED' : 'ALL');
      setStmtMeta({
        fileName,
        detectedBankLabel: res.detectedBank?.label || null,
        headerRowIndex: res.headerRowIndex || 1,
        detectedColumns: res.detectedColumns || {},
        columnHeaders: res.columnHeaders || [],
        lastBalance: res.lastBalance || 0,
      });
      // Tự mở thanh cấu hình cột nếu file không nhận diện được cột diễn giải
      if (!overrides) {
        setShowColMapper(res.detectedColumns?.description === undefined);
      }
      if (res.lastBalance > 0) {
        setStatementClosingInput(res.lastBalance);
      }
      const autoIds = res.items
        .filter((it) => !it.isDuplicate)
        .map((it) => it.id);
      setSelectedStmtIds(autoIds);

      const dupNum = res.items.filter((it) => it.isDuplicate).length;
      const internalNum = res.items.filter((it) => !it.isDuplicate && it.isInternalTransfer).length;
      const reviewNum = res.items.filter(
        (it) => !it.isDuplicate && !it.isInternalTransfer && it.confidence !== 'HIGH'
      ).length;
      setSettleSuccessMsg(
        `Đã đọc ${res.items.length} giao dịch từ "${fileName}" vào ${targetAcc}${
          res.detectedBank ? ` (${res.detectedBank.label})` : ''
        }.${internalNum > 0 ? ` Có ${internalNum} lệnh nội bộ qua TK 113.` : ''}${
          reviewNum > 0 ? ` Có ${reviewNum} dòng cần kiểm tra trước khi duyệt.` : ''
        }${dupNum > 0 ? ` Đã bỏ chọn sẵn ${dupNum} dòng trùng.` : ''}`
      );
      setTimeout(() => setSettleSuccessMsg(''), 8000);
    } else {
      notifyUiError(res.error || 'Không đọc được dòng giao dịch nào từ file sao kê.');
    }
  };

  const handleImportStatementExcelHere = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    const isCsv = file.name.toLowerCase().endsWith('.csv');

    reader.onload = (evt) => {
      try {
        const rawData = evt.target?.result;
        setUploadedStmtFile({ data: rawData, fileName: file.name });
        runParseStatement(rawData, file.name, null);
      } catch (err) {
        notifyUiError('Lỗi đọc sao kê: ' + err.message);
      }
    };
    if (isCsv) reader.readAsText(file, 'utf-8');
    else reader.readAsArrayBuffer(file);
    e.target.value = '';
  };

  const handleRemapStatementColumn = (fieldKey, colIndexVal) => {
    if (!uploadedStmtFile || !stmtMeta) return;
    const nextMap = { ...(stmtMeta.detectedColumns || {}) };
    if (colIndexVal === '' || colIndexVal === null || Number(colIndexVal) < 0) {
      delete nextMap[fieldKey];
    } else {
      nextMap[fieldKey] = Number(colIndexVal);
    }
    runParseStatement(uploadedStmtFile.data, uploadedStmtFile.fileName, nextMap, effectiveReconcileBankAcc);
  };

  const handleManualStmtPasteSubmit = async (e) => {
    e.preventDefault();
    const lines = String(manualStmtText || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      notifyUiError('Vui lòng dán ít nhất 1 dòng sao kê theo định dạng: Ngày | Diễn giải | Tiền vào | Tiền ra | TK Đối ứng.');
      return;
    }
    const parsedRows = lines
      .map((line) => {
        const parts = line.split('|').map((s) => s.trim());
        return {
          date: parts[0] || getTodayVN(),
          description: parts[1] || 'Giao dịch sao kê ngân hàng',
          inflow: Number(String(parts[2] || '0').replace(/[^\d.-]/g, '')) || 0,
          outflow: Number(String(parts[3] || '0').replace(/[^\d.-]/g, '')) || 0,
          contra_account: parts[4] || '',
        };
      })
      .filter((r) => r.inflow > 0 || r.outflow > 0);
    if (parsedRows.length === 0) {
      notifyUiError('Không tìm thấy số tiền hợp lệ (> 0) trong nội dung vừa dán.');
      return;
    }
    if (typeof importBankStatementBatch === 'function') {
      const count = await importBankStatementBatch(parsedRows, effectiveReconcileBankAcc);
      if (count > 0) {
        setManualStmtText('');
        setShowManualStmtPaste(false);
        setSettleSuccessMsg(`Đã ghi sổ ${count} dòng sao kê vào ${effectiveReconcileBankAcc}.`);
        setTimeout(() => setSettleSuccessMsg(''), 5000);
      } else {
        notifyUiError('Không ghi sổ được dòng nào. Vui lòng kiểm tra lại định dạng ngày, tài khoản đối ứng và số tiền.');
      }
    }
  };

  const handleUpdateImportedStmtField = (rowId, patch) => {
    setImportedStmtRows((prev) =>
      prev.map((r) => (r.id === rowId ? { ...r, ...patch } : r))
    );
  };

  const handlePostImportedStmt = async () => {
    const selected = importedStmtRows.filter((r) => selectedStmtIds.includes(r.id));
    if (selected.length === 0 || typeof reconcileBankBatch !== 'function' || isPostingStmt) return;
    setIsPostingStmt(true);
    try {
      const matchedPairs = selected.map((row) => ({
        bankRow: {
          id: row.id,
          date: row.date,
          refNo: row.refNo,
          inflow: row.inflow,
          outflow: row.outflow,
          description: row.description,
          counterparty: row.counterparty,
          partnerId: row.partnerId || null,
          partnerName: row.partnerName || row.counterparty || '',
          isInternalTransfer: Boolean(row.isInternalTransfer),
          suggestedDebit: row.suggestedDebit,
          suggestedCredit: row.suggestedCredit,
        },
        matchType: row.matchType,
        erpRecord: row.erpRecord,
        partnerId: row.partnerId || null,
        partnerName: row.partnerName || row.counterparty || '',
        isInternalTransfer: Boolean(row.isInternalTransfer),
        suggestedDebit: row.suggestedDebit,
        suggestedCredit: row.suggestedCredit,
      }));
      const res = await reconcileBankBatch(
        { matchedPairs, bankAccount: effectiveReconcileBankAcc },
        userProfile
      );
      if (res?.success) {
        const postedSet = new Set(
          Array.isArray(res.postedRowIds) && res.postedRowIds.length > 0
            ? res.postedRowIds
            : selectedStmtIds
        );
        setImportedStmtRows((prev) => prev.filter((r) => !postedSet.has(r.id)));
        setSelectedStmtIds((prev) => prev.filter((id) => !postedSet.has(id)));
        setSettleSuccessMsg(
          res.message || `Đã ghi sổ ${res.createdCount || postedSet.size} chứng từ sao kê vào ${effectiveReconcileBankAcc}.`
        );
        setTimeout(() => setSettleSuccessMsg(''), 8000);
      } else {
        notifyUiError(res?.message || 'Không thể ghi sổ các dòng sao kê đã chọn.');
      }
    } catch (err) {
      notifyUiError('Lỗi ghi sổ sao kê: ' + err.message);
    } finally {
      setIsPostingStmt(false);
    }
  };

  const commitCreateLoan = async (facility, bName) => {
    try {
      if (typeof addBankLoan === 'function') {
        const res = await addBankLoan({
          ...newLoanForm,
          credit_limit_total: facility.credit_limit_total || 10e9,
          principal_amount: Number(newLoanForm.principal_amount || 0),
          interest_rate_yearly: Number(newLoanForm.interest_rate_yearly || 0),
        });
        if (res?.error || res?.success === false) {
          notifyUiError(res?.error || res?.message || 'Không thể lưu khế ước nhận nợ.');
          return;
        }
      }
      setShowAddModal(false);
      setSettleSuccessMsg(`Đã tạo thành công Khế ước nhận nợ ${newLoanForm.contract_no} tại ${bName}.`);
      setTimeout(() => setSettleSuccessMsg(''), 5000);
    } catch (err) {
      notifyUiError(err?.message || 'Lỗi tạo khế ước nhận nợ.');
    }
  };

  // Xử lý tạo KUNN mới
  const handleCreateLoanSubmit = async (e) => {
    e.preventDefault();
    const bName = newLoanForm.bank_name || 'ACB';
    const facility = BANK_FACILITIES?.[bName] || { credit_limit_total: 10e9 };
    const currentBorrowed = bankStats.banks?.[bName]?.borrowed || 0;
    const remainingLimit = Math.max(0, (facility.credit_limit_total || 0) - currentBorrowed);

    if (Number(newLoanForm.principal_amount || 0) > remainingLimit) {
      setConfirmDialog({
        title: `Vượt hạn mức tín dụng ${bName}`,
        message: `Số tiền vay (${formatVND(newLoanForm.principal_amount)} ₫) vượt quá hạn mức khả dụng của ngân hàng ${bName} (còn ${formatVND(remainingLimit)} ₫). Bạn có muốn tiếp tục giải ngân không?`,
        tone: 'danger',
        confirmLabel: 'Xác nhận giải ngân',
        onConfirm: async () => {
          setConfirmDialog(null);
          await commitCreateLoan(facility, bName);
        },
      });
      return;
    }

    await commitCreateLoan(facility, bName);
  };

  // Xử lý tất toán KUNN
  const handleConfirmSettleLoan = async () => {
    if (!settleModalLoan) return;
    try {
      if (typeof settleBankLoan === 'function') {
        const res = await settleBankLoan(settleModalLoan.id, effectiveSettleBankAcc);
        if (res?.error || res?.success === false) {
          notifyUiError(res?.error || res?.message || 'Không thể tất toán khế ước.');
          return;
        }
      }
      setSettleSuccessMsg(
        `Đã tất toán thành công Khế ước ${settleModalLoan.contract_no}! Hệ thống đã tự động định khoản Nợ TK 3411 / Có TK ${effectiveSettleBankAcc} số tiền ${formatVND(
          settleModalLoan.principal_amount
        )} ₫.`
      );
      setSettleModalLoan(null);
      setTimeout(() => setSettleSuccessMsg(''), 6000);
    } catch (err) {
      notifyUiError(err?.message || 'Lỗi tất toán khế ước nhận nợ.');
    }
  };

  if (!isAuthorizedBank) {
    return (
      <div className="bg-white rounded-[var(--radius-lg)] border border-rose-200 p-8 text-center max-w-lg mx-auto my-12">
        <div className="w-12 h-12 rounded-[var(--radius-lg)] bg-rose-50 text-rose-600 flex items-center justify-center mx-auto mb-3 text-2xl">
          <i className="ph ph-shield-warning" />
        </div>
        <h2 className="text-base font-bold text-slate-900">Không có quyền truy cập Tiền Gửi & Vay</h2>
        <p className="text-xs text-slate-500 mt-1">
          Phân hệ Ngân hàng (1121) & Khế ước vay (341) chỉ dành cho Ban Giám Đốc và Kế toán Tổng hợp.
        </p>
      </div>
    );
  }

  const bankFlowNodes = [
    {
      id: 'bank-req',
      label: 'Đề nghị chi tiền',
      sublabel: 'Hàng chờ đề nghị đã duyệt & tạo UNC 1 chạm',
      icon: 'ph ph-signature',
      accentClass: 'bg-amber-50 text-amber-600',
      onClick: () => setActiveSubTab('requests_bank'),
    },
    {
      id: 'bank-in',
      label: 'Thu tiền (Giấy Báo Có)',
      sublabel: 'Thu thường, theo HĐ 131, nhiều B2B, chuyển nội bộ',
      icon: 'ph ph-arrow-down-left',
      accentClass: 'bg-emerald-50 text-emerald-600',
      menuItems: [
        {
          id: 'bc-normal',
          label: 'Thu tiền thường (Báo Có)',
          desc: 'Báo có tiền gửi ngân hàng (TK 711 / 1388)',
          icon: 'ph ph-bank',
          badge: 'BC',
          onClick: () => openBankVoucherModal('BC', 'BC_NORMAL'),
        },
        {
          id: 'bc-131',
          label: 'Thu tiền theo hóa đơn (131)',
          desc: 'Khách hàng B2B chuyển khoản trả nợ',
          icon: 'ph ph-user-check',
          badge: '131',
          onClick: () => openBankVoucherModal('BC', 'BC_131'),
        },
        {
          id: 'bc-multi',
          label: 'Thu nhiều khách hàng B2B',
          desc: 'Ghi nhận hàng loạt công nợ 131 trong 1 lần',
          icon: 'ph ph-users-three',
          badge: 'B2B',
          onClick: () => openBankVoucherModal('BC', 'BC_MULTI_B2B'),
        },
        {
          id: 'bc-transfer',
          label: 'Chuyển tiền nội bộ (Két -> NH / Giữa 2 TK NH)',
          desc: 'Sinh duy nhất 1 chứng từ — chống ghi trùng',
          icon: 'ph ph-arrows-left-right',
          badge: '1111⇄1121',
          onClick: () => openInternalTransferModal('1111-VP', bankAccountsList[0]?.code || '1121.VCB'),
        },
      ],
    },
    {
      id: 'bank-out',
      label: 'Chi tiền (Ủy nhiệm chi)',
      sublabel: 'Chi thường, trả NCC 331, thuế/BHXH/lương, rút nội bộ',
      icon: 'ph ph-arrow-up-right',
      accentClass: 'bg-rose-50 text-rose-600',
      menuItems: [
        ...BANK_PAYMENT_PRESETS.map((p) => ({
          id: p.id,
          label: p.label,
          desc: p.desc,
          icon: 'ph ph-paper-plane-right',
          badge: p.contra,
          onClick: () => openBankVoucherModal('BN', p.id),
        })),
        {
          id: 'bn-transfer',
          label: 'Chuyển tiền nội bộ (NH -> Két VP / 2 TK NH)',
          desc: 'Rút tiền gửi về két 1111-VP hoặc chuyển khác NH',
          icon: 'ph ph-arrows-left-right',
          badge: '1121⇄1111',
          onClick: () => openInternalTransferModal(bankAccountsList[0]?.code || '1121.VCB', '1111-VP'),
        },
      ],
    },
    {
      id: 'bank-reconcile',
      label: 'Đối chiếu ngân hàng & KUNN',
      sublabel: 'Khớp sao kê sổ phụ NH & theo dõi khế ước vay 341',
      icon: 'ph ph-checks',
      accentClass: 'bg-[var(--teal-soft)] text-[var(--teal)]',
      onClick: () => setActiveSubTab('bank_reconcile'),
    },
  ];

  const bankQuickReports = [
    {
      id: 'qr-s08',
      label: 'Bảng kê số dư ngân hàng (S08-DN)',
      code: 'S08-DN',
      icon: 'ph ph-bank',
      onClick: () => setActiveSubTab('cashflow_ledger'),
    },
    {
      id: 'qr-daily',
      label: 'Bảng kê số dư tiền theo từng TK',
      code: '1121',
      icon: 'ph ph-coins',
      onClick: () => setActiveSubTab('bank_reconcile'),
    },
    {
      id: 'qr-3411',
      label: 'Bảng kê chứng từ theo khế ước vay',
      code: '3411',
      icon: 'ph ph-book-open',
      onClick: () => setActiveSubTab('ledger_3411'),
    },
    {
      id: 'qr-loans',
      label: 'Báo cáo tổng hợp tình hình khế ước vay',
      code: '341',
      icon: 'ph ph-receipt',
      onClick: () => setActiveSubTab('loans'),
    },
    {
      id: 'qr-forecast',
      label: 'Dự báo dòng tiền 14 ngày',
      code: 'Forecast',
      icon: 'ph ph-chart-line-up',
      onClick: () => setActiveSubTab('forecast'),
    },
  ];

  const bankBottomShortcuts = [
    {
      id: 'bsc-bank',
      label: 'Tài khoản Ngân hàng',
      icon: 'ph ph-bank',
      onClick: () => setActiveTab && setActiveTab('settings'),
    },
    {
      id: 'bsc-cust',
      label: 'Khách hàng B2B',
      icon: 'ph ph-address-book',
      onClick: () => setActiveTab && setActiveTab('customer_directory'),
    },
    {
      id: 'bsc-hr',
      label: 'Nhân viên & Lương',
      icon: 'ph ph-users',
      onClick: () => setActiveTab && setActiveTab('hr_payroll'),
    },
    {
      id: 'bsc-ledgers',
      label: 'Sổ sách & HĐĐT',
      icon: 'ph ph-file-xls',
      onClick: () => setActiveTab && setActiveTab('ledgers_tax'),
    },
    {
      id: 'bsc-opt',
      label: 'Tùy chọn Ngân hàng',
      icon: 'ph ph-sliders',
      onClick: () => setActiveTab && setActiveTab('settings'),
    },
  ];

  const bankHubTabs = [
    { id: 'process', label: 'Quy trình', icon: 'ph ph-flow-arrow' },
    { id: 'requests_bank', label: 'Đề nghị chi', icon: 'ph ph-signature' },
    { id: 'bank_vouchers', label: 'Thu, chi tiền gửi', icon: 'ph ph-arrows-left-right', badge: bankVouchersList.length },
    { id: 'bank_reconcile', label: 'Sao kê & Đối chiếu NH', icon: 'ph ph-checks' },
    {
      id: 'loans',
      label: 'Khế ước vay (341)',
      icon: 'ph ph-receipt',
      badge: (Array.isArray(bankLoans) ? bankLoans : []).filter((l) => l?.status === 'ACTIVE').length,
    },
    { id: 'cashflow_ledger', label: 'Sổ 111 - 112 (S08-DN)', icon: 'ph ph-book-open-text' },
    { id: 'forecast', label: 'Dự báo 14 ngày', icon: 'ph ph-chart-line-up' },
    { id: 'ledger_3411', label: 'Sổ vay 3411', icon: 'ph ph-book-open' },
  ];

  return (
    <div className="space-y-4">
      {/* Thông báo Toast */}
      {settleSuccessMsg && (
        <div className="px-4 py-3 bg-[var(--ok-soft)] border border-[var(--ok)]/25 text-[var(--ok)] rounded-[var(--radius-md)] text-xs font-medium flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <i className="ph ph-check-circle text-base shrink-0"></i>
            <span>{settleSuccessMsg}</span>
          </div>
          <button type="button" onClick={() => setSettleSuccessMsg('')} className="text-[var(--ok)] hover:opacity-80 cursor-pointer">
            <i className="ph ph-x text-sm"></i>
          </button>
        </div>
      )}

      {uiErrorBanner && (
        <div className="px-4 py-3 bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-[var(--flame)] rounded-[var(--radius-md)] text-xs font-medium flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <i className="ph ph-warning-circle text-base shrink-0"></i>
            <span>{uiErrorBanner}</span>
          </div>
          <button type="button" onClick={() => setUiErrorBanner('')} className="text-[var(--flame)] hover:opacity-80 cursor-pointer">
            <i className="ph ph-x text-sm"></i>
          </button>
        </div>
      )}

      <ErpProcessHub
        title="Tiền gửi ngân hàng & Khế ước vay"
        headerBadge={
          <Badge tone="teal" variant="soft" className="tabular-nums">
            Số dư 1121: {formatVND(liveCashflowLedger?.balance112 || 0)} ₫
          </Badge>
        }
        headerRight={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => openInternalTransferModal('1111-VP', bankAccountsList[0]?.code || '1121.VCB')}
            >
              <i className="ph ph-arrows-left-right text-[var(--teal)]" />
              <span>Chuyển tiền nội bộ</span>
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => setShowAddModal(true)}
            >
              <i className="ph ph-plus"></i>
              <span>Lập khế ước</span>
            </Button>
          </>
        }
        tabs={bankHubTabs}
        activeTab={activeSubTab}
        onTabChange={setActiveSubTab}
        flowNodes={bankFlowNodes}
        quickReports={bankQuickReports}
        bottomShortcuts={bankBottomShortcuts}
        processNotice={
          /* 4 CHỈ SỐ DÒNG TIỀN THỰC & HẠN MỨC VAY ĐỒNG BỘ */
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {/* Card 1: Tồn Két Sắt (TK 111) */}
        <div className="bg-white p-4 rounded-[var(--radius-lg)] border border-slate-100/90-slate-200/40 hover: transition-all flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs  font-bold text-slate-500 tracking-wider">
              Tồn Két Sắt (TK 111)
            </span>
            <span className="w-8 h-8 rounded-[var(--radius-md)] bg-teal-50 text-teal-600 flex items-center justify-center">
              <i className="ph ph-vault text-base"></i>
            </span>
          </div>
          <div className="my-2">
            <div className="text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
              {formatVND(liveCashflowLedger?.balance111 || 0)}{' '}
              <span className="text-xs font-normal text-slate-500">₫</span>
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">Tiền mặt tại két các trạm xăng & VP</p>
          </div>
          <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px]">
            <span className="text-teal-700 font-semibold bg-teal-50 px-2 py-0.5 rounded-md border border-teal-100">
              Đã kiểm quỹ ca
            </span>
            <button
              type="button"
              onClick={() => {
                setActiveSubTab('cashflow_ledger');
                setCashflowAccountFilter('111');
              }}
              className="text-teal-700 hover:text-teal-800 font-semibold flex items-center gap-0.5 cursor-pointer"
            >
              Xem sổ 111 &rarr;
            </button>
          </div>
        </div>

        {/* Card 2: Số Dư Ngân Hàng (TK 112) */}
        <div className="bg-white p-4 rounded-[var(--radius-lg)] border border-slate-100/90-slate-200/40 hover: transition-all flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs  font-bold text-slate-500 tracking-wider">
              Số Dư Ngân Hàng (TK 112)
            </span>
            <span className="w-8 h-8 rounded-[var(--radius-md)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center">
              <i className="ph ph-bank text-base"></i>
            </span>
          </div>
          <div className="my-2">
            <div className="text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
              {formatVND(liveCashflowLedger?.balance112 || 0)}{' '}
              <span className="text-xs font-normal text-slate-500">₫</span>
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">Tài khoản 1121 đã hạch toán</p>
          </div>
          <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px]">
            <span className="text-[var(--teal)] font-semibold bg-[var(--teal-soft)] px-2 py-0.5 rounded-md border border-[var(--teal)]/30">
              Khớp sổ phụ NH
            </span>
            <button
              type="button"
              onClick={() => {
                setActiveSubTab('cashflow_ledger');
                setCashflowAccountFilter('112');
              }}
              className="text-[var(--teal)] hover:text-[var(--teal)] font-semibold flex items-center gap-0.5 cursor-pointer"
            >
              Xem sổ 112 &rarr;
            </button>
          </div>
        </div>

        {/* Card 3: Tiền Quẹt Thẻ POS Chờ Về (131-POS) */}
        <div className="bg-white p-4 rounded-[var(--radius-lg)] border border-slate-100/90-slate-200/40 hover: transition-all flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs  font-bold text-slate-500 tracking-wider">
              Quẹt Thẻ POS Chờ Về (131-POS)
            </span>
            <span className="w-8 h-8 rounded-[var(--radius-md)] bg-amber-50 text-amber-600 flex items-center justify-center">
              <i className="ph ph-credit-card text-base"></i>
            </span>
          </div>
          <div className="my-2">
            <div className="text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
              {formatVND(liveCashflowLedger?.balance131Pos || 0)}{' '}
              <span className="text-xs font-normal text-slate-500">₫</span>
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">Tiền quẹt POS tại trạm chờ quyết toán T+1</p>
          </div>
          <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px]">
            <span className="text-amber-700 font-semibold bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200">
              Quyết toán T+1
            </span>
            <button
              type="button"
              onClick={() => {
                setActiveSubTab('cashflow_ledger');
                setCashflowAccountFilter('ALL');
              }}
              className="text-amber-700 hover:text-amber-800 font-semibold flex items-center gap-0.5 cursor-pointer"
            >
              Xem dòng tiền &rarr;
            </button>
          </div>
        </div>

        {/* Card 4: Hạn Mức Vay Còn Khả Dụng */}
        <div className="bg-[var(--surface-muted)] text-white p-4 rounded-[var(--radius-lg)] space-y-2 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs  font-bold text-slate-300 tracking-wider">
              Hạn Mức Vay Còn Khả Dụng
            </span>
            <span className="p-1.5 bg-white/10 rounded-[var(--radius-md)] text-white">
              <i className="ph ph-credit-card text-sm"></i>
            </span>
          </div>
          <div>
            <div className="text-2xl font-bold tracking-tight tabular-nums text-emerald-400">
              {(effectiveTotalAvailable / 1e9).toFixed(2)}{' '}
              <span className="text-xs font-normal text-slate-300">Tỷ ₫</span>
            </div>
            <div className="text-[11px] text-slate-300 mt-0.5 flex justify-between">
              <span>
                Đang vay: <b className="text-amber-400">{(effectiveTotalBorrowed / 1e9).toFixed(2)} Tỷ</b>
              </span>
              <span>
                Tổng: <b>{(bankStats.totalLimit / 1e9).toFixed(1)} Tỷ</b>
              </span>
            </div>
            {loanLedgerSummary.closing > 0 && bankStats.totalBorrowed !== loanLedgerSummary.closing && (
              <div className="text-[10px] text-slate-400 mt-0.5 truncate">
                Sổ cái 341*: {formatVND(loanLedgerSummary.closing)} ₫ • KUNN: {formatVND(bankStats.totalBorrowed)} ₫
              </div>
            )}
          </div>
          <div>
            <div className="w-full bg-white/20 h-1.5 rounded-full overflow-hidden">
              <div
                className="bg-emerald-400 h-full rounded-full transition-all"
                style={{ width: `${Math.min(100, Number(effectiveUtilizationRate || 0))}%` }}
              ></div>
            </div>
            <div className="flex justify-between items-center text-[11px] text-slate-400 mt-1">
              <span>Tỷ lệ vay: {Number(effectiveUtilizationRate || 0).toFixed(1)}%</span>
              <button
                type="button"
                onClick={() => setActiveSubTab('loans')}
                className="text-teal-300 hover:text-teal-200 font-semibold flex items-center gap-0.5 cursor-pointer"
              >
                Chi tiết KUNN &rarr;
              </button>
            </div>
          </div>
        </div>
      </div>
        }
      >

      {/* SUBTAB MỚI 1: ĐỀ NGHỊ CHI */}
      {activeSubTab === 'requests_bank' && (
        <Requests embedded onCreateVoucherFromRequest={handleCreateBankVoucherFromRequest} />
      )}

      {/* SUBTAB MỚI 2: THU, CHI TIỀN GỬI (1121) + IN A4 BC / UNC */}
      {activeSubTab === 'bank_vouchers' && (
        <div className="space-y-4">
          <MisaReportParamBar
            title="Tham số Thu, Chi Tiền gửi"
            compact
            dateFrom={bvDateFrom}
            dateTo={bvDateTo}
            onDateChange={(f, t) => {
              setBvDateFrom(f);
              setBvDateTo(t);
            }}
            partnerFilter={bvPartnerFilter}
            onPartnerChange={setBvPartnerFilter}
            partners={partners}
            searchText={bankVoucherSearch}
            onSearchChange={setBankVoucherSearch}
            onReset={() => {
              setBvDateFrom('2026-01-01');
              setBvDateTo('2026-12-31');
              setBvPartnerFilter('');
              setBankVoucherSearch('');
              setBankVoucherFilter('ALL');
            }}
          />
          <div className="bg-white rounded-[var(--radius-lg)] px-5 py-3-[0_2px_10px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setBankVoucherFilter('ALL')}
                className={`px-3 py-1.5 rounded-[var(--radius-md)] text-xs font-semibold ${
                  bankVoucherFilter === 'ALL' ? 'bg-[#E8F7F4] text-[#0D9488]' : 'bg-slate-50 text-slate-600'
                }`}
              >
                Tất cả TK 1121
              </button>
              {bankAccountsList.map((b) => (
                <button
                  key={b.code}
                  type="button"
                  onClick={() => setBankVoucherFilter(b.code)}
                  className={`px-3 py-1.5 rounded-[var(--radius-md)] text-xs font-semibold ${
                    bankVoucherFilter === b.code ? 'bg-[#E8F7F4] text-[#0D9488]' : 'bg-slate-50 text-slate-600'
                  }`}
                >
                  {b.code}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={bankVoucherSearch}
                onChange={(e) => setBankVoucherSearch(e.target.value)}
                placeholder="Tìm số BC/UNC, đối tác..."
                className="px-3 py-1.5 bg-[#F4FAF9] border border-slate-200/80 rounded-[var(--radius-md)] text-xs"
              />
              <button
                type="button"
                onClick={() => openBankVoucherModal('BC', 'BC_NORMAL')}
                className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-[var(--radius-md)] text-xs font-bold"
              >
                + Báo Có (Thu NH)
              </button>
              <button
                type="button"
                onClick={() => openBankVoucherModal('BN', 'BN_NORMAL')}
                className="px-3 py-1.5 bg-[#0F294A] hover:bg-[#12355B] text-white rounded-[var(--radius-md)] text-xs font-bold"
              >
                + Ủy Nhiệm Chi (Chi NH)
              </button>
            </div>
          </div>

          <div className="bg-white rounded-[var(--radius-lg)]-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="text-slate-400 font-medium border-b border-slate-100">
                    <th className="p-3.5">Ngày</th>
                    <th className="p-3.5">Số CT</th>
                    <th className="p-3.5">Nguồn</th>
                    <th className="p-3.5">Đối tượng</th>
                    <th className="p-3.5">Diễn giải</th>
                    <th className="p-3.5">Định khoản</th>
                    <th className="p-3.5 text-right">Số tiền (VNĐ)</th>
                    <th className="p-3.5 text-center">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredBankVouchers.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="p-8 text-center text-slate-400">
                        Chưa có chứng từ thu/chi tiền gửi ngân hàng nào.
                      </td>
                    </tr>
                  ) : (
                    filteredBankVouchers.map((v) => {
                      const isIn = isBankAccount(v.debit_account);
                      return (
                        <tr key={`${v.voucher_no}_${v.id}`} className="hover:bg-slate-50/70">
                          <td className="p-3.5 font-mono text-slate-600 whitespace-nowrap">{v.voucher_date}</td>
                          <td className="p-3.5 font-mono font-bold whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => setEditVoucherTarget({ id: v.voucher_id || null, no: v.voucher_no })}
                              title="Bấm để Xem / Bỏ ghi / Sửa chứng từ kiểu MISA"
                              className={`hover:underline cursor-pointer ${isIn ? 'text-emerald-700' : 'text-rose-700'}`}
                            >
                              {v.voucher_no}
                            </button>
                          </td>
                          <td className="p-3.5 whitespace-nowrap">
                            {v.is_auto ? (
                              <span
                                className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-[var(--teal-soft)] text-[var(--teal)]"
                                title={v.source_module}
                              >
                                Tự động
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-[#E8F7F4] text-[#0D9488]">
                                Nhập tay
                              </span>
                            )}
                          </td>
                          <td className="p-3.5 font-medium text-slate-800 max-w-[180px] truncate">{v.partner_name}</td>
                          <td className="p-3.5 text-slate-600 max-w-[260px] truncate">{v.reason}</td>
                          <td className="p-3.5 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                            Nợ {v.debit_account} / Có {v.credit_account}
                          </td>
                          <td className={`p-3.5 text-right tabular-nums font-mono font-bold whitespace-nowrap ${isIn ? 'text-emerald-700' : 'text-rose-700'}`}>
                            {isIn ? '+' : '-'}{formatVND(v.amount)}
                          </td>
                          <td className="p-3.5 text-center whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setEditVoucherTarget({ id: v.voucher_id || null, no: v.voucher_no })}
                                title="Xem, Bỏ ghi & Sửa chứng từ kiểu MISA"
                                className="px-2 py-1 rounded-lg bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200/70 font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <i className="ph ph-pencil-simple" /> Sửa
                              </button>
                              <button
                                type="button"
                                onClick={() => setPreviewVoucherData(v)}
                                className="px-2 py-1 rounded-lg bg-slate-50 hover:bg-[#E8F7F4] text-slate-700 hover:text-[#0D9488] font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <i className="ph ph-printer" /> In A4
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUBTAB MỚI 3: SAO KÊ & ĐỐI CHIẾU NGÂN HÀNG (1121) — ĐẦU MỐI DUY NHẤT */}
      {activeSubTab === 'bank_reconcile' && (
        <div className="space-y-4">
          {/* Bảng số dư từng tài khoản 1121 & So khớp số dư sao kê */}
          <div className="bg-white rounded-[var(--radius-lg)] p-5 border border-slate-100/80 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Đối Chiếu Số Dư Sổ Tiền Gửi (S08-DN) & Sao Kê Ngân Hàng</h3>
                <p className="text-xs text-slate-500">
                  Hỗ trợ tải trực tiếp sao kê Excel / CSV xuất từ Shinhan Bank, ACB, MB Bank, VCB, BIDV hoặc file mẫu chuẩn — tự phân loại Thu/Chi, đối chiếu NCC/KH và cho phép chỉnh sửa trước khi ghi sổ.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => downloadBankStatementTemplate(effectiveReconcileBankAcc, systemConfig?.companyLegal)}
                  className="px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-[var(--radius-md)] text-xs font-semibold flex items-center gap-1.5"
                >
                  <i className="ph ph-download-simple text-teal-600" /> Tải mẫu (.xlsx)
                </button>
                <button
                  type="button"
                  onClick={() => downloadStatementTemplateCSV(effectiveReconcileBankAcc)}
                  className="px-2.5 py-1.5 bg-white hover:bg-slate-50 text-slate-600 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium flex items-center gap-1"
                >
                  <i className="ph ph-file-csv" /> CSV
                </button>
                <button
                  type="button"
                  onClick={() => setShowManualStmtPaste((v) => !v)}
                  className="px-2.5 py-1.5 bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium flex items-center gap-1"
                >
                  <i className="ph ph-file-text" /> {showManualStmtPaste ? 'Ẩn dán text' : 'Dán sao kê text'}
                </button>
                <label className="px-3.5 py-1.5 bg-[#0D9488] hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 cursor-pointer">
                  <i className="ph ph-upload-simple" />
                  <span>Import Sao Kê (.xlsx / .csv)</span>
                  <input type="file" accept=".xlsx,.xls,.csv" onChange={handleImportStatementExcelHere} className="hidden" />
                </label>
                <ExcelImportExportBar
                  schemaKey="BANK_TRANSACTIONS"
                  compact
                  hideTemplate
                  hideImport
                  exportRows={(filteredBankVouchers || []).map((v) => {
                    const isIn = String(v.debit_account || '').startsWith('112');
                    return {
                      tx_date: v.voucher_date || '',
                      ref_no: v.voucher_no || '',
                      bank_account: isIn ? v.debit_account : v.credit_account,
                      counterparty: v.partner_name || '',
                      description: v.reason || '',
                      debit_out: isIn ? 0 : Number(v.amount || 0),
                      credit_in: isIn ? Number(v.amount || 0) : 0,
                      contra_account: isIn ? v.credit_account : v.debit_account,
                    };
                  })}
                />
              </div>
            </div>

            {showManualStmtPaste && (
              <form onSubmit={handleManualStmtPasteSubmit} className="p-3.5 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-700">Dán dòng sao kê nhanh cho {effectiveReconcileBankAcc}:</span>
                  <span className="text-[11px] text-slate-500">Định dạng: YYYY-MM-DD | Diễn giải | Tiền vào | Tiền ra | TK Đối ứng (vd: 635, 6425, 131, 331)</span>
                </div>
                <textarea
                  rows={3}
                  value={manualStmtText}
                  onChange={(e) => setManualStmtText(e.target.value)}
                  placeholder="2026-01-15 | Thu lãi vay Shinhan Bank | 0 | 16382268 | 635"
                  className="w-full p-2.5 border border-slate-300 rounded-lg font-mono text-xs bg-white"
                />
                <button type="submit" className="px-3.5 py-1.5 bg-[#0D9488] hover:bg-teal-700 text-white font-bold rounded-lg text-xs">
                  + Ghi sổ vào {effectiveReconcileBankAcc}
                </button>
              </form>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="text-slate-400 font-medium border-b border-slate-100">
                    <th className="p-3">Tài khoản Ngân hàng</th>
                    <th className="p-3 text-right">Dư đầu kỳ</th>
                    <th className="p-3 text-right">Tổng Báo Có (Nợ 1121)</th>
                    <th className="p-3 text-right">Tổng Báo Nợ (Có 1121)</th>
                    <th className="p-3 text-right">Số dư Sổ 1121</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {perBankBalances.map((b) => {
                    const isSelected = effectiveReconcileBankAcc === b.code;
                    return (
                      <tr
                        key={b.code}
                        onClick={() => {
                          setReconcileBankAcc(b.code);
                          setStatementClosingInput(0);
                        }}
                        className={`cursor-pointer transition-colors ${isSelected ? 'bg-[#E8F7F4]/80' : 'hover:bg-slate-50/70'}`}
                      >
                        <td className="p-3 font-bold text-slate-900 flex items-center gap-2">
                          <span className={`w-2 h-2 rounded-full ${isSelected ? 'bg-teal-600' : 'bg-slate-200'}`} />
                          <span>{b.label}</span>
                        </td>
                        <td className="p-3 text-right font-mono tabular-nums">{formatVND(b.opening)} ₫</td>
                        <td className="p-3 text-right font-mono tabular-nums text-emerald-700">+{formatVND(b.inAmount)} ₫</td>
                        <td className="p-3 text-right font-mono tabular-nums text-rose-700">-{formatVND(b.outAmount)} ₫</td>
                        <td className="p-3 text-right font-mono tabular-nums font-bold text-slate-900">{formatVND(b.closing)} ₫</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* So khớp số dư cuối kỳ sao kê giấy / PDF */}
            {(() => {
              const bookBal = Number(activeReconcileBankRow?.closing || 0);
              const diff = Number(statementClosingInput || 0) - bookBal;
              return (
                <div className="p-4 rounded-[var(--radius-lg)] bg-[#F4FAF9] border border-slate-100 grid grid-cols-1 md:grid-cols-3 gap-4 items-center text-xs">
                  <div>
                    <div className="text-slate-500 font-medium mb-1">Số dư cuối kỳ trên Sổ ({effectiveReconcileBankAcc}):</div>
                    <div className="text-lg font-bold font-mono text-slate-900 tabular-nums">{formatVND(bookBal)} ₫</div>
                  </div>
                  <div>
                    <label className="block text-slate-600 font-semibold mb-1">Nhập số dư cuối kỳ theo Sao kê NH:</label>
                    <CurrencyInput
                      value={statementClosingInput}
                      onChange={(val) => setStatementClosingInput(val)}
                      className="w-full px-3 py-2 bg-white border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-sm text-slate-900"
                    />
                  </div>
                  <div>
                    <div className="text-slate-500 font-medium mb-1">Chênh lệch đối chiếu:</div>
                    <div className={`text-base font-bold font-mono tabular-nums ${statementClosingInput === 0 ? 'text-slate-400' : diff === 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {statementClosingInput === 0 ? 'Chưa nhập số dư sao kê' : diff === 0 ? '✓ Khớp tuyệt đối 0 ₫' : `${diff > 0 ? '+' : ''}${formatVND(diff)} ₫`}
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Bảng cân đối nhanh TK 113 (Luân chuyển tiền nội bộ giữa các TK ngân hàng cùng pháp nhân) */}
            {recon113.hasActivity && (
              <div className="p-3.5 rounded-[var(--radius-lg)] bg-white border border-slate-200/80 grid grid-cols-1 md:grid-cols-4 gap-3 items-center text-xs">
                <div>
                  <div className="text-[11px] font-semibold text-slate-600">Đối chiếu TK 113 (Luân chuyển nội bộ)</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Nạp đủ cả 2 đầu chuyển đi & nhận về giữa 4 TK NH để TK 113 về 0 ₫
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Tổng chuyển đi (Nợ 113 · {recon113.debitCount} lệnh)</div>
                  <div className="font-mono font-bold text-slate-900 tabular-nums mt-0.5">
                    {formatVND(recon113.totalDebit113)} ₫
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Tổng nhận về (Có 113 · {recon113.creditCount} lệnh)</div>
                  <div className="font-mono font-bold text-slate-900 tabular-nums mt-0.5">
                    {formatVND(recon113.totalCredit113)} ₫
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Chênh lệch TK 113</div>
                  <div
                    className={`font-mono font-bold tabular-nums mt-0.5 ${
                      recon113.isBalanced ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {recon113.isBalanced
                      ? 'Khớp tuyệt đối 0 ₫'
                      : `${recon113.netDiff113 > 0 ? '+' : ''}${formatVND(recon113.netDiff113)} ₫ (Chờ đối ứng TK còn lại)`}
                  </div>
                </div>
              </div>
            )}

            {importedStmtRows.length > 0 && (
              <div className="space-y-3 pt-4 border-t border-slate-200/80">
                <datalist id="bank-stmt-accounts-datalist">
                  {bankAccountsList.map((b) => (
                    <option key={b.code} value={b.code}>{b.label}</option>
                  ))}
                  <option value="113">113 — Tiền đang chuyển (Luân chuyển nội bộ giữa các TK NH)</option>
                  <option value="1111-VP">1111-VP — Quỹ tiền mặt Văn phòng</option>
                  <option value="1111">1111 — Tiền mặt tại quỹ</option>
                  <option value="131">131 — Phải thu khách hàng (B2B / KHACH_LE)</option>
                  <option value="1388">1388 — Phải thu khác</option>
                  <option value="331">331 — Phải trả người bán (NCC)</option>
                  <option value="33311">33311 — Thuế GTGT phải nộp</option>
                  <option value="3334">3334 — Thuế TNDN phải nộp</option>
                  <option value="3335">3335 — Thuế TNCN phải nộp</option>
                  <option value="3338">3338 — Lệ phí môn bài / thuế khác</option>
                  <option value="334">334 — Phải trả người lao động</option>
                  <option value="3383">3383 — Bảo hiểm xã hội</option>
                  <option value="3388">3388 — Phải trả khác (Trả mượn / Chi hộ / Chia lợi nhuận)</option>
                  <option value="3411">3411 — Vay ngắn hạn / khế ước ngân hàng</option>
                  <option value="341">341 — Vay và nợ thuê tài chính</option>
                  <option value="515">515 — Doanh thu hoạt động tài chính (Lãi TG)</option>
                  <option value="635">635 — Chi phí tài chính (Lãi vay)</option>
                  <option value="641">641 — Chi phí bán hàng tại trạm</option>
                  <option value="6427">6427 — Chi phí dịch vụ mua ngoài / Phí NH</option>
                  <option value="6428">6428 — Chi phí bằng tiền khác</option>
                  <option value="141">141 — Tạm ứng nhân viên</option>
                  <option value="242">242 — Chi phí trả trước</option>
                </datalist>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-bold text-slate-900 flex flex-wrap items-center gap-2">
                      <span>Kiểm tra & Duyệt sao kê cho</span>
                      <span className="font-mono text-teal-800 bg-teal-50 px-2 py-0.5 rounded border border-teal-200/70">
                        {effectiveReconcileBankAcc}
                      </span>
                      {stmtMeta?.detectedBankLabel && (
                        <span className="text-[11px] font-medium text-slate-500">
                          ({stmtMeta.detectedBankLabel} • Dòng tiêu đề #{stmtMeta.headerRowIndex})
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Kiểm tra lại các dòng gắn nhãn <span className="font-semibold text-slate-700">Cần kiểm tra</span>, chọn đúng Đối tượng công nợ (131 / 331) rồi bấm Duyệt & Ghi sổ.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {Array.isArray(stmtMeta?.columnHeaders) && stmtMeta.columnHeaders.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowColMapper((v) => !v)}
                        className={`px-3 py-1.5 border rounded-[var(--radius-md)] text-xs font-semibold inline-flex items-center gap-1.5 ${
                          showColMapper
                            ? 'bg-slate-800 text-white border-slate-800'
                            : 'bg-white hover:bg-slate-50 border-slate-200 text-slate-700'
                        }`}
                      >
                        <i className="ph ph-columns" />
                        <span>Cột đọc file</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setImportedStmtRows([]);
                        setSelectedStmtIds([]);
                        setStmtMeta(null);
                        setUploadedStmtFile(null);
                        setShowColMapper(false);
                      }}
                      className="px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-600 rounded-[var(--radius-md)] text-xs font-semibold"
                    >
                      Xóa danh sách tạm
                    </button>
                    <button
                      type="button"
                      disabled={selectedStmtIds.length === 0 || isPostingStmt}
                      onClick={handlePostImportedStmt}
                      className="px-4 py-1.5 bg-[#0F294A] hover:bg-[#12355B] disabled:opacity-50 text-white rounded-[var(--radius-md)] text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <i className="ph ph-check-square-offset" />
                      <span>{isPostingStmt ? 'Đang ghi sổ Supabase...' : `Duyệt & Ghi sổ (${selectedStmtIds.length} dòng)`}</span>
                    </button>
                  </div>
                </div>

                {/* Bảng ánh xạ cột Excel (chỉnh trực tiếp nếu ngân hàng đặt tên cột đặc thù) */}
                {showColMapper && Array.isArray(stmtMeta?.columnHeaders) && stmtMeta.columnHeaders.length > 0 && (
                  <div className="p-3.5 rounded-[var(--radius-md)] bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-slate-800">
                        Ánh xạ cột từ file &ldquo;{stmtMeta.fileName}&rdquo;
                      </span>
                      <span className="text-[11px] text-slate-500">
                        Đổi chọn cột nếu ngân hàng dùng tên cột riêng — bảng bên dưới sẽ tự đọc lại ngay lập tức
                      </span>
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5">
                      {[
                        { key: 'date', label: 'Ngày giao dịch' },
                        { key: 'description', label: 'Nội dung gốc' },
                        { key: 'outflow', label: 'Tiền ra (Ghi Nợ)' },
                        { key: 'inflow', label: 'Tiền vào (Ghi Có)' },
                        { key: 'counterparty', label: 'Đối tác (nếu có)' },
                        { key: 'balance', label: 'Số dư cuối' },
                      ].map((f) => (
                        <div key={f.key}>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">{f.label}</label>
                          <select
                            value={
                              stmtMeta.detectedColumns?.[f.key] !== undefined
                                ? String(stmtMeta.detectedColumns[f.key])
                                : ''
                            }
                            onChange={(e) => handleRemapStatementColumn(f.key, e.target.value)}
                            className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-[11px] text-slate-800 outline-none focus:border-teal-600"
                          >
                            <option value="">-- Không dùng --</option>
                            {stmtMeta.columnHeaders.map((col) => (
                              <option key={col.index} value={String(col.index)}>
                                {col.label}
                                {col.sample ? ` (${col.sample.slice(0, 22)})` : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Thanh tổng hợp đối chiếu số liệu đang chọn */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 p-3 rounded-[var(--radius-md)] bg-slate-50/90 border border-slate-200/70 text-xs">
                  <div>
                    <div className="text-[11px] text-slate-500">Đang chọn ghi sổ</div>
                    <div className="font-mono font-bold text-slate-900 tabular-nums mt-0.5">
                      {selectedStmtIds.length} / {stmtStats.total} giao dịch
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Tổng Báo Có (Thu vào)</div>
                    <div className="font-mono font-bold text-emerald-700 tabular-nums mt-0.5">
                      +{formatVND(stmtStats.selectedInflow)} ₫
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Tổng Báo Nợ (Chi ra)</div>
                    <div className="font-mono font-bold text-rose-700 tabular-nums mt-0.5">
                      -{formatVND(stmtStats.selectedOutflow)} ₫
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Số dư dự kiến sau ghi sổ</div>
                    <div className="font-mono font-bold text-slate-900 tabular-nums mt-0.5">
                      {formatVND(
                        Number(activeReconcileBankRow?.closing || 0) +
                          stmtStats.selectedInflow -
                          stmtStats.selectedOutflow
                      )}{' '}
                      ₫
                    </div>
                  </div>
                </div>

                {/* Bộ lọc nhanh trạng thái rà soát */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex flex-wrap items-center gap-1 bg-slate-100/80 p-1 rounded-[var(--radius-md)] text-[11px] font-semibold">
                    {[
                      { id: 'UNPOSTED', label: `Chưa hạch toán (${stmtStats.unpostedCount})` },
                      { id: 'REVIEW', label: `Cần kiểm tra (${stmtStats.reviewCount})` },
                      ...(stmtStats.internal113Count > 0
                        ? [{ id: 'INTERNAL', label: `Nội bộ 113 (${stmtStats.internal113Count})` }]
                        : []),
                      { id: 'HIGH', label: `Khớp chuẩn (${stmtStats.highCount})` },
                      { id: 'IN', label: `Thu vào (${stmtStats.inCount})` },
                      { id: 'OUT', label: `Chi ra (${stmtStats.outCount})` },
                      { id: 'ALL', label: `Tất cả (${stmtStats.total})` },
                      ...(stmtStats.dupCount > 0 ? [{ id: 'DUP', label: `Đã ghi sổ / ẩn (${stmtStats.dupCount})` }] : []),
                    ].map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setStmtFilter(tab.id)}
                        className={`px-2.5 py-1 rounded transition-colors ${
                          stmtFilter === tab.id
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                  {stmtStats.missingPartnerCount > 0 && (
                    <div className="text-[11px] font-medium text-amber-800 bg-amber-50/80 border border-amber-200/80 px-2.5 py-1 rounded-[var(--radius-md)] inline-flex items-center gap-1.5">
                      <i className="ph ph-warning-circle text-amber-600" />
                      <span>Có {stmtStats.missingPartnerCount} dòng TK 131/331 đang chọn chưa gắn Đối tượng công nợ</span>
                    </div>
                  )}
                </div>

                <div className="overflow-auto max-h-[68vh] border border-slate-200/80 rounded-[var(--radius-md)]">
                  <table className="w-full min-w-[940px] table-fixed text-xs text-left border-collapse">
                    <thead className="bg-slate-50 text-slate-600 sticky top-0 z-20 shadow-[0_1px_0_0_#e2e8f0]">
                      <tr>
                        <th className="p-2 w-[36px] text-center">
                          <input
                            type="checkbox"
                            className="w-3.5 h-3.5 rounded accent-teal-700 cursor-pointer"
                            checked={
                              filteredImportedStmtRows.length > 0 &&
                              filteredImportedStmtRows.every((r) => selectedStmtIds.includes(r.id))
                            }
                            onChange={(e) => {
                              const visibleIds = filteredImportedStmtRows.map((r) => r.id);
                              setSelectedStmtIds((prev) =>
                                e.target.checked
                                  ? [...new Set([...prev, ...visibleIds])]
                                  : prev.filter((id) => !visibleIds.includes(id))
                              );
                            }}
                          />
                        </th>
                        <th className="p-2 w-[88px]">Ngày GD</th>
                        <th className="p-2 w-[132px] text-right">Số tiền</th>
                        <th className="p-2">Diễn giải &amp; Trạng thái đối chiếu</th>
                        <th className="p-2 w-[215px]">Đối tượng (131 / 331)</th>
                        <th className="p-2 w-[108px]">TK Nợ</th>
                        <th className="p-2 w-[108px]">TK Có</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {filteredImportedStmtRows.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="p-6 text-center text-slate-400">
                            Không có giao dịch nào trong nhóm lọc này.
                          </td>
                        </tr>
                      ) : (
                        filteredImportedStmtRows.map((row) => {
                          const isSelected = selectedStmtIds.includes(row.id);
                          const needsPartner =
                            String(row.suggestedDebit || '').startsWith('131') ||
                            String(row.suggestedDebit || '').startsWith('331') ||
                            String(row.suggestedCredit || '').startsWith('131') ||
                            String(row.suggestedCredit || '').startsWith('331');
                          const isMissingPartner = isSelected && needsPartner && !row.partnerId;

                          const statusBadge = row.isDuplicate
                            ? { text: `Đã ghi (${row.duplicateVoucherNo || 'trùng'})`, cls: 'bg-slate-100 text-slate-600 border-slate-200' }
                            : row.isInternalTransfer
                              ? { text: 'Nội bộ 113', cls: 'bg-teal-50 text-teal-800 border-teal-200/80' }
                              : row.confidence === 'HIGH'
                                ? { text: 'Khớp chuẩn', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200/80' }
                                : { text: 'Cần kiểm tra', cls: 'bg-amber-50 text-amber-800 border-amber-200/80' };

                          return (
                            <tr
                              key={row.id}
                              className={
                                row.isDuplicate
                                  ? 'bg-slate-50/70 text-slate-400'
                                  : isSelected
                                    ? 'hover:bg-slate-50/60'
                                    : 'opacity-70 hover:opacity-100 hover:bg-slate-50/50'
                              }
                            >
                              <td className="p-2 text-center align-top pt-2.5">
                                <input
                                  type="checkbox"
                                  className="w-3.5 h-3.5 rounded accent-teal-700 cursor-pointer"
                                  checked={isSelected}
                                  onChange={(e) =>
                                    setSelectedStmtIds((prev) =>
                                      e.target.checked ? [...prev, row.id] : prev.filter((id) => id !== row.id)
                                    )
                                  }
                                />
                              </td>
                              <td className="p-2 align-top pt-2.5 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                                <div className="font-semibold">{row.date}</div>
                                {row.refNo && !String(row.refNo).startsWith('SK-') && (
                                  <div className="text-[10px] text-slate-400 truncate" title={row.refNo}>
                                    {row.refNo}
                                  </div>
                                )}
                              </td>
                              <td
                                className={`p-2 align-top pt-2.5 text-right font-mono text-[12px] font-bold tabular-nums whitespace-nowrap ${
                                  row.inflow > 0 ? 'text-emerald-700' : 'text-rose-700'
                                }`}
                              >
                                {row.inflow > 0 ? `+${formatVND(row.inflow)} ₫` : `-${formatVND(row.outflow)} ₫`}
                                <div className="text-[10px] font-sans font-medium text-slate-400 mt-0.5">
                                  {row.inflow > 0 ? 'Báo Có (Thu)' : 'Báo Nợ (Chi)'}
                                </div>
                              </td>
                              <td className="p-2 align-top min-w-0">
                                <textarea
                                  rows={2}
                                  value={row.description || ''}
                                  title={row.description || ''}
                                  onChange={(e) =>
                                    handleUpdateImportedStmtField(row.id, { description: e.target.value })
                                  }
                                  className="w-full px-1.5 py-1 border border-transparent hover:border-slate-200 focus:border-teal-500 focus:bg-white rounded text-[11.5px] font-medium text-slate-900 bg-transparent outline-none resize-y leading-snug overflow-hidden focus:overflow-auto"
                                />
                                {row.counterparty &&
                                  !String(row.description || '')
                                    .toUpperCase()
                                    .includes(String(row.counterparty).toUpperCase().slice(0, 12)) && (
                                    <div className="text-[10.5px] text-slate-600 px-1.5 truncate" title={row.counterparty}>
                                      <span className="text-slate-400">Đối tác SK:</span> {row.counterparty}
                                    </div>
                                  )}
                                {row.rawDescription && row.rawDescription !== row.description && (
                                  <div className="text-[10.5px] text-slate-500 px-1.5 truncate" title={row.rawDescription}>
                                    <span className="text-slate-400">Gốc:</span> {row.rawDescription}
                                  </div>
                                )}
                                <div className="flex flex-wrap items-center gap-1.5 mt-1 px-1.5">
                                  <span
                                    className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold border shrink-0 ${statusBadge.cls}`}
                                  >
                                    {statusBadge.text}
                                  </span>
                                  {row.matchLabel && (
                                    <span
                                      className="text-[10.5px] text-slate-500 truncate max-w-full"
                                      title={row.matchLabel}
                                    >
                                      {row.matchLabel}
                                    </span>
                                  )}
                                </div>
                                {row.isCashWithdrawReview && (
                                  <div className="flex flex-wrap items-center gap-1 mt-1.5 px-1.5">
                                    <span className="text-[10px] text-slate-500 mr-0.5">Chọn nhanh TK Nợ:</span>
                                    {[
                                      { acc: '1388', label: '1388 (Cổ đông rút)' },
                                      { acc: '1111-VP', label: '1111-VP (Nhập quỹ)' },
                                      { acc: '141', label: '141 (Tạm ứng)' },
                                      { acc: '3388', label: '3388 (Trả mượn/Chi hộ)' },
                                    ].map((preset) => (
                                      <button
                                        key={preset.acc}
                                        type="button"
                                        onClick={() =>
                                          handleUpdateImportedStmtField(row.id, {
                                            suggestedDebit: preset.acc,
                                            confidence: 'HIGH',
                                          })
                                        }
                                        className={`px-2 py-0.5 rounded text-[10px] font-semibold border cursor-pointer transition-colors ${
                                          row.suggestedDebit === preset.acc
                                            ? 'bg-teal-700 text-white border-teal-700'
                                            : 'bg-white text-slate-700 border-slate-200 hover:border-teal-500'
                                        }`}
                                      >
                                        {preset.label}
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </td>
                              <td className="p-2 align-top pt-2">
                                <SearchableSelect
                                  size="xs"
                                  allowEmpty
                                  value={row.partnerId || ''}
                                  placeholder={needsPartner ? '-- Chọn đối tượng --' : '-- Không bắt buộc --'}
                                  emptyLabel={needsPartner ? '-- Chọn đối tượng (131/331) --' : '-- Không bắt buộc --'}
                                  searchPlaceholder="Gõ tên NCC, KH, MST..."
                                  dropdownMinWidth={340}
                                  options={searchablePartnerOptions}
                                  onChange={(nextVal) => {
                                    const nextId = nextVal || null;
                                    const found = partnerSelectOptions.find((p) => String(p.id) === String(nextId));
                                    handleUpdateImportedStmtField(row.id, {
                                      partnerId: nextId,
                                      partnerName: found?.name || '',
                                    });
                                  }}
                                  className={
                                    isMissingPartner
                                      ? 'border-amber-400 text-amber-900 bg-amber-50/40'
                                      : ''
                                  }
                                />
                              </td>
                              <td className="p-2 align-top pt-2">
                                <SearchableSelect
                                  size="xs"
                                  selectedDisplay="value"
                                  value={row.suggestedDebit || ''}
                                  placeholder="TK Nợ"
                                  searchPlaceholder="Gõ mã TK (vd: 331, 6427)..."
                                  dropdownMinWidth={300}
                                  options={searchableStmtAccountOptions}
                                  onChange={(val) =>
                                    handleUpdateImportedStmtField(row.id, { suggestedDebit: val })
                                  }
                                  className="font-mono font-semibold"
                                />
                              </td>
                              <td className="p-2 align-top pt-2">
                                <SearchableSelect
                                  size="xs"
                                  selectedDisplay="value"
                                  value={row.suggestedCredit || ''}
                                  placeholder="TK Có"
                                  searchPlaceholder="Gõ mã TK (vd: 1121, 131)..."
                                  dropdownMinWidth={300}
                                  options={searchableStmtAccountOptions}
                                  onChange={(val) =>
                                    handleUpdateImportedStmtField(row.id, { suggestedCredit: val })
                                  }
                                  className="font-mono font-semibold"
                                />
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* Bảng tích chọn đối chiếu chứng từ đã ghi sổ của tài khoản ngân hàng đang chọn */}
          <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100/80 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-bold text-slate-900">
                  Tích đối chiếu chứng từ đã ghi sổ trên <span className="font-mono text-teal-700">{effectiveReconcileBankAcc}</span>
                </h4>
                <p className="text-[11px] text-slate-500">
                  Đánh dấu các bút toán đã khớp với sao kê giấy / PDF của ngân hàng
                </p>
              </div>
              <span className="text-xs font-semibold text-slate-600 font-mono">
                Đã khớp: {bankReconcileLedgerRows.filter((je) => bankReconciledIds.includes(je.id)).length} / {bankReconcileLedgerRows.length}
              </span>
            </div>
            <div className="overflow-x-auto max-h-80">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-slate-50 text-slate-500 sticky top-0">
                  <tr>
                    <th className="p-2.5 text-center w-16">Khớp SK</th>
                    <th className="p-2.5">Ngày</th>
                    <th className="p-2.5">Số chứng từ</th>
                    <th className="p-2.5">Diễn giải</th>
                    <th className="p-2.5">Đối ứng</th>
                    <th className="p-2.5 text-right">Số tiền</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {bankReconcileLedgerRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-6 text-center text-slate-400">
                        Chưa có bút toán phát sinh trong kỳ cho tài khoản {effectiveReconcileBankAcc}.
                      </td>
                    </tr>
                  ) : (
                    bankReconcileLedgerRows.map((je) => {
                      const isRec = bankReconciledIds.includes(je.id);
                      const isInflow = je.debit_account === effectiveReconcileBankAcc;
                      const contra = isInflow ? je.credit_account : je.debit_account;
                      return (
                        <tr key={je.id} className={isRec ? 'bg-emerald-50/40' : 'hover:bg-slate-50/60'}>
                          <td className="p-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={isRec}
                              onChange={() => typeof toggleBankReconcile === 'function' && toggleBankReconcile(je.id)}
                              className="w-4 h-4 rounded accent-teal-600 cursor-pointer"
                            />
                          </td>
                          <td className="p-2.5 font-mono text-slate-600 whitespace-nowrap">{je.entry_date}</td>
                          <td className="p-2.5 font-mono font-bold text-slate-900 whitespace-nowrap">{je.voucher_no}</td>
                          <td className="p-2.5 text-slate-700">{je.description}</td>
                          <td className="p-2.5 font-mono text-slate-600">{contra}</td>
                          <td className={`p-2.5 text-right font-mono font-bold tabular-nums whitespace-nowrap ${isInflow ? 'text-emerald-700' : 'text-rose-700'}`}>
                            {isInflow ? `+${formatVND(je.amount)} ₫` : `-${formatVND(je.amount)} ₫`}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* NỘI DUNG SUBTAB 0: SỔ DÒNG TIỀN HỢP NHẤT (TK 111, 112) */}
      {activeSubTab === 'cashflow_ledger' && (
        <div className="space-y-4">
          <MisaReportParamBar
            title="Tham số Sổ Tiền mặt & Ngân hàng (S08-DN)"
            compact
            dateFrom={cfDateFrom}
            dateTo={cfDateTo}
            onDateChange={(f, t) => {
              setCfDateFrom(f);
              setCfDateTo(t);
            }}
            searchText={cashflowSearch}
            onSearchChange={setCashflowSearch}
            onReset={() => {
              setCfDateFrom('2026-01-01');
              setCfDateTo('2026-12-31');
              setCashflowAccountFilter('ALL');
              setCashflowSourceFilter('ALL');
              setCashflowSearch('');
            }}
          />
          {/* Thanh bộ lọc .soft-segmented theo Tài khoản và Nguồn phát sinh */}
          <div className="bg-white p-3.5 rounded-[var(--radius-lg)] border border-slate-100/90-slate-200/40 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Lọc theo Tài khoản (111, 112) */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold text-slate-500  tracking-wider flex items-center gap-1">
                  <i className="ph ph-wallet text-sm text-[#0D9488]"></i> Tài khoản:
                </span>
                <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-[var(--radius-md)]">
                  <button
                    type="button"
                    onClick={() => setCashflowAccountFilter('ALL')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                      cashflowAccountFilter === 'ALL'
                        ? 'bg-white text-slate-900 font-bold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Tất cả (111+112)
                  </button>
                  <button
                    type="button"
                    onClick={() => setCashflowAccountFilter('111')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 ${
                      cashflowAccountFilter === '111'
                        ? 'bg-white text-teal-800 font-bold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <span className="w-2 h-2 rounded-full bg-teal-500"></span>
                    111 - Tiền mặt
                  </button>
                  <button
                    type="button"
                    onClick={() => setCashflowAccountFilter('112')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 ${
                      cashflowAccountFilter === '112'
                        ? 'bg-white text-[var(--teal)] font-bold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <span className="w-2 h-2 rounded-full bg-[var(--teal)]"></span>
                    112 - Ngân hàng
                  </button>
                </div>
              </div>

              {/* Ô tìm kiếm nhanh */}
              <div className="relative min-w-[240px] flex-1 max-w-xs">
                <i className="ph ph-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"></i>
                <input
                  type="text"
                  value={cashflowSearch}
                  onChange={(e) => setCashflowSearch(e.target.value)}
                  placeholder="Tìm số CT, diễn giải, trạm..."
                  className="w-full pl-9 pr-3 py-1.5 bg-[#F4FAF9] border border-slate-200/80 rounded-[var(--radius-md)] text-xs focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-[#0D9488] focus:bg-white transition-all font-medium text-slate-800"
                />
              </div>
            </div>

            {/* Lọc theo Nguồn phát sinh */}
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
              <span className="text-xs font-bold text-slate-500  tracking-wider flex items-center gap-1">
                <i className="ph ph-funnel text-sm text-[#0D9488]"></i> Nguồn phát sinh:
              </span>
              <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-[var(--radius-md)]">
                <button
                  type="button"
                  onClick={() => setCashflowSourceFilter('ALL')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    cashflowSourceFilter === 'ALL'
                      ? 'bg-white text-slate-900 font-bold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Tất cả nguồn ({liveCashflowLedger?.transactions?.length || 0})
                </button>
                <button
                  type="button"
                  onClick={() => setCashflowSourceFilter('SHIFT_M16')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center gap-1 ${
                    cashflowSourceFilter === 'SHIFT_M16'
                      ? 'bg-white text-emerald-800 font-bold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <i className="ph ph-gas-pump text-emerald-600"></i> Bán hàng M16
                </button>
                <button
                  type="button"
                  onClick={() => setCashflowSourceFilter('CREDIT_B2B')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center gap-1 ${
                    cashflowSourceFilter === 'CREDIT_B2B'
                      ? 'bg-white text-[var(--teal)] font-bold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <i className="ph ph-hand-coins text-[var(--teal)]"></i> Thu nợ B2B
                </button>
                <button
                  type="button"
                  onClick={() => setCashflowSourceFilter('EXPENSE_OP')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center gap-1 ${
                    cashflowSourceFilter === 'EXPENSE_OP'
                      ? 'bg-white text-amber-800 font-bold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <i className="ph ph-receipt text-amber-600"></i> Chi vận hành
                </button>
                <button
                  type="button"
                  onClick={() => setCashflowSourceFilter('BANK_LOAN')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center gap-1 ${
                    cashflowSourceFilter === 'BANK_LOAN'
                      ? 'bg-white text-purple-800 font-bold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <i className="ph ph-bank text-purple-600"></i> Vay ngân hàng
                </button>
              </div>

              {/* Thông tin dòng tiền tổng hợp theo bộ lọc */}
              <div className="ml-auto flex items-center gap-3 text-xs">
                <div className="hidden sm:flex items-center gap-1 text-slate-500">
                  <span>Khớp:</span>
                  <b className="text-slate-800 font-bold">{filteredCashflowTxs.length}</b> dòng
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-lg border border-emerald-100 font-semibold tabular-nums">
                    Thu: +{formatVND(cashflowStats.totalIn)} ₫
                  </span>
                  <span className="text-rose-700 bg-rose-50 px-2 py-0.5 rounded-lg border border-rose-100 font-semibold tabular-nums">
                    Chi: -{formatVND(cashflowStats.totalOut)} ₫
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* BẢNG SỔ DÒNG TIỀN HỢP NHẤT */}
          <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100/90-slate-200/40 overflow-hidden">
            <div className="overflow-x-auto min-w-full">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-100 text-slate-500  tracking-wider text-[11px] font-bold">
                    <th className="py-3 px-3.5 whitespace-nowrap">Ngày ghi sổ</th>
                    <th className="py-3 px-3 whitespace-nowrap">Số chứng từ</th>
                    <th className="py-3 px-3 whitespace-nowrap">Nguồn phát sinh</th>
                    <th className="py-3 px-2.5 text-center whitespace-nowrap">TK</th>
                    <th className="py-3 px-3 min-w-[260px]">Diễn giải nghiệp vụ</th>
                    <th className="py-3 px-2.5 whitespace-nowrap text-center">Đơn vị</th>
                    <th className="py-3 px-3.5 text-right whitespace-nowrap text-emerald-700 font-bold">
                      Thu (Vào)
                    </th>
                    <th className="py-3 px-3.5 text-right whitespace-nowrap text-rose-700 font-bold">
                      Chi (Ra)
                    </th>
                    <th className="py-3 px-3.5 text-right whitespace-nowrap text-slate-800 font-bold">
                      Tồn lũy kế
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredCashflowTxs.length === 0 ? (
                    <tr>
                      <td colSpan="9" className="py-12 text-center text-slate-400">
                        <div className="flex flex-col items-center justify-center gap-2">
                          <i className="ph ph-tray text-3xl text-slate-300"></i>
                          <p className="font-medium text-slate-500">
                            Không tìm thấy giao dịch dòng tiền nào phù hợp với bộ lọc hiện tại.
                          </p>
                          <button
                            type="button"
                            onClick={() => {
                              setCashflowAccountFilter('ALL');
                              setCashflowSourceFilter('ALL');
                              setCashflowSearch('');
                            }}
                            className="mt-1 px-3 py-1 rounded-lg bg-teal-50 text-teal-700 text-xs font-semibold hover:bg-teal-100 transition-colors cursor-pointer"
                          >
                            Xóa bộ lọc & Xem tất cả
                          </button>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    filteredCashflowTxs.map((row) => {
                      const runningVal =
                        cashflowAccountFilter === '111'
                          ? row.running111
                          : cashflowAccountFilter === '112'
                          ? row.running112
                          : row.runningTotal;

                      return (
                        <tr
                          key={row.id}
                          className="hover:bg-teal-50/30 transition-colors group"
                        >
                          {/* Ngày ghi sổ */}
                          <td className="py-2.5 px-3.5 whitespace-nowrap text-slate-600 font-medium font-mono text-[11px]">
                            {row.date ? row.date.split('-').reverse().join('/') : '-'}
                          </td>

                          {/* Số chứng từ */}
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => row.voucher_no && row.voucher_no !== '-' && setEditVoucherTarget({ id: null, no: row.voucher_no })}
                              title="Bấm để Xem / Bỏ ghi / Sửa chứng từ kiểu MISA"
                              className="font-mono font-semibold text-[11px] text-teal-800 hover:text-teal-950 bg-teal-50/70 hover:bg-teal-100 px-2 py-0.5 rounded border border-teal-200/70 cursor-pointer"
                            >
                              {row.voucher_no || '-'}
                            </button>
                          </td>

                          {/* Nguồn phát sinh */}
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {row.source_module === 'SHIFT_M16' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/60">
                                <i className="ph ph-gas-pump text-[11px]"></i> Bán hàng M16
                              </span>
                            )}
                            {row.source_module === 'CREDIT_B2B' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-semibold bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30/60">
                                <i className="ph ph-hand-coins text-[11px]"></i> Thu nợ B2B
                              </span>
                            )}
                            {row.source_module === 'EXPENSE_OP' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200/60">
                                <i className="ph ph-receipt text-[11px]"></i> Chi vận hành
                              </span>
                            )}
                            {row.source_module === 'BANK_LOAN' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-semibold bg-purple-50 text-purple-700 border border-purple-200/60">
                                <i className="ph ph-bank text-[11px]"></i> Vay ngân hàng
                              </span>
                            )}
                          </td>

                          {/* Tài khoản */}
                          <td className="py-2.5 px-2.5 text-center whitespace-nowrap">
                            {row.account_code?.startsWith('111') && (
                              <span className="font-mono font-bold text-[11px] text-teal-800 bg-teal-50 px-1.5 py-0.5 rounded border border-teal-200/60">
                                {row.account_code}
                              </span>
                            )}
                            {row.account_code?.startsWith('112') && (
                              <span className="font-mono font-bold text-[11px] text-[var(--teal)] bg-[var(--teal-soft)] px-1.5 py-0.5 rounded border border-[var(--teal)]/30/60">
                                {row.account_code}
                              </span>
                            )}
                          </td>

                          {/* Diễn giải nghiệp vụ */}
                          <td className="py-2.5 px-3 text-slate-800 leading-snug">
                            <span className="font-medium">{row.description}</span>
                          </td>

                          {/* Trạm / Đơn vị */}
                          <td className="py-2.5 px-2.5 text-center whitespace-nowrap">
                            <span className="text-[11px] text-slate-600 bg-slate-50 px-1.5 py-0.5 rounded border border-slate-200/60 font-medium">
                              {row.station_code || 'VP'}
                            </span>
                          </td>

                          {/* Thu (Vào) */}
                          <td className="py-2.5 px-3.5 text-right whitespace-nowrap tabular-nums text-emerald-600 font-semibold">
                            {row.inflow > 0 ? `+${formatVND(row.inflow)} ₫` : '-'}
                          </td>

                          {/* Chi (Ra) */}
                          <td className="py-2.5 px-3.5 text-right whitespace-nowrap tabular-nums text-rose-600 font-semibold">
                            {row.outflow > 0 ? `-${formatVND(row.outflow)} ₫` : '-'}
                          </td>

                          {/* Tồn lũy kế */}
                          <td className="py-2.5 px-3.5 text-right whitespace-nowrap tabular-nums text-slate-900 font-bold">
                            {formatVND(runningVal)} ₫
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
                {/* Hàng tổng cộng cuối bảng */}
                {filteredCashflowTxs.length > 0 && (
                  <tfoot>
                    <tr className="bg-slate-50 border-t-2 border-slate-200 font-bold text-xs text-slate-800">
                      <td colSpan="6" className="py-3 px-3.5 text-right  tracking-wider text-[11px] text-slate-600">
                        Tổng Phát Sinh Theo Bộ Lọc:
                      </td>
                      <td className="py-3 px-3.5 text-right tabular-nums text-emerald-700 font-bold">
                        +{formatVND(cashflowStats.totalIn)} ₫
                      </td>
                      <td className="py-3 px-3.5 text-right tabular-nums text-rose-700 font-bold">
                        -{formatVND(cashflowStats.totalOut)} ₫
                      </td>
                      <td className="py-3 px-3.5 text-right tabular-nums text-teal-800 font-bold">
                        Dòng tiền ròng: {formatVND(cashflowStats.net)} ₫
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        </div>
      )}

      {/* NỘI DUNG SUBTAB 1: QUẢN LÝ KHẾ ƯỚC NHẬN NỢ (KUNN) */}
      {activeSubTab === 'loans' && (
        <div className="space-y-4">
          {/* ĐỒNG BỘ SỐ DƯ ĐẦU KỲ & SỔ CÁI NỢ VAY (NHÓM TK 341*) */}
          <div className="bg-white p-4 rounded-[var(--radius-lg)] border border-slate-200/80 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <i className="ph ph-scales text-teal-600 text-base"></i>
                <span className="font-bold text-xs text-slate-900">
                  Đồng bộ Dư nợ vay từ Số dư đầu kỳ &amp; Sổ cái (TK 341 / 3411 / 3412)
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveSubTab('ledger_3411')}
                className="text-[11px] font-bold text-teal-700 hover:underline cursor-pointer"
              >
                Xem Sổ chi tiết 341* &rarr;
              </button>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/70">
                <div className="text-[11px] text-slate-500">Số dư đầu kỳ (341*)</div>
                <div className="font-bold text-slate-900 tabular-nums mt-0.5">
                  {formatVND(loanLedgerSummary.opening)} ₫
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-amber-50/70 border border-amber-200/70">
                <div className="text-[11px] text-amber-800">Vay thêm trong kỳ (Có 341*)</div>
                <div className="font-bold text-amber-900 tabular-nums mt-0.5">
                  +{formatVND(loanLedgerSummary.borrowedInPeriod)} ₫
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-emerald-50/70 border border-emerald-200/70">
                <div className="text-[11px] text-emerald-800">Trả gốc trong kỳ (Nợ 341*)</div>
                <div className="font-bold text-emerald-900 tabular-nums mt-0.5">
                  -{formatVND(loanLedgerSummary.repaidInPeriod)} ₫
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-teal-50/80 border border-teal-200">
                <div className="text-[11px] text-teal-800 font-semibold">Dư nợ cuối kỳ (Sổ cái 341*)</div>
                <div className="font-bold text-teal-900 tabular-nums mt-0.5">
                  {formatVND(loanLedgerSummary.closing)} ₫
                </div>
              </div>
            </div>
            {loanLedgerSummary.closing > bankStats.totalBorrowed && (
              <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong>Đối chiếu:</strong> Còn{' '}
                  <b className="tabular-nums">{formatVND(loanLedgerSummary.closing - bankStats.totalBorrowed)} ₫</b> dư nợ vay
                  từ Số dư đầu kỳ / Sổ cái 341* chưa gán vào danh sách Khế ước chi tiết (KUNN). Bạn có thể khai báo Khế ước để
                  nhắc ngày đáo hạn, hoặc theo dõi tổng dư nợ trực tiếp trên Sổ vay 341*.
                </span>
              </div>
            )}
          </div>

          {/* THẺ TỔNG HỢP HẠN MỨC 3 NGÂN HÀNG CHI TIẾT */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            {/* Thẻ Ngân hàng ACB */}
            <div className="bg-white p-4 rounded-[var(--radius-lg)] border border-slate-100-slate-200/50 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[var(--teal)]"></span>
                  <span className="font-bold text-xs text-slate-900">ACB (Á Châu)</span>
                </div>
                <span className="px-2 py-0.5 text-[11px] font-bold bg-[var(--teal-soft)] text-[var(--teal)] rounded-lg border border-[var(--teal)]/30">
                  {bankStats.banks?.ACB?.activeCount || 0} KUNN vay
                </span>
              </div>
              <div>
                <div className="text-xl font-bold text-slate-900 tabular-nums">
                  {((bankStats.banks?.ACB?.borrowed || 0) / 1e9).toFixed(2)}{' '}
                  <span className="text-xs font-normal text-slate-500">/ 15.0 Tỷ ₫</span>
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Khả dụng:{' '}
                  <b className="text-emerald-600 tabular-nums">
                    {Math.max(0, (15e9 - (bankStats.banks?.ACB?.borrowed || 0)) / 1e9).toFixed(2)} Tỷ ₫
                  </b>
                </div>
              </div>
              <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-500 truncate">
                {BANK_FACILITIES?.ACB?.collateral_summary || 'Bất động sản Trạm 01 Tô Ký'}
              </div>
              <div className="w-full bg-slate-100 h-1.5 rounded-full overflow-hidden">
                <div
                  className="bg-[var(--teal)] h-full rounded-full"
                  style={{ width: `${Math.min(100, ((bankStats.banks?.ACB?.borrowed || 0) / 15e9) * 100)}%` }}
                ></div>
              </div>
            </div>

            {/* Thẻ Ngân hàng SHINHAN */}
            <div className="bg-white p-4 rounded-[var(--radius-lg)] border border-slate-100-slate-200/50 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[var(--teal)]"></span>
                  <span className="font-bold text-xs text-slate-900">SHINHAN VIỆT NAM</span>
                </div>
                <span className="px-2 py-0.5 text-[11px] font-bold bg-[var(--teal-soft)] text-[var(--teal)] rounded-lg border border-[var(--teal)]/30">
                  {bankStats.banks?.SHINHAN?.activeCount || 0} KUNN vay
                </span>
              </div>
              <div>
                <div className="text-xl font-bold text-slate-900 tabular-nums">
                  {((bankStats.banks?.SHINHAN?.borrowed || 0) / 1e9).toFixed(2)}{' '}
                  <span className="text-xs font-normal text-slate-500">/ 10.0 Tỷ ₫</span>
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Khả dụng:{' '}
                  <b className="text-emerald-600 tabular-nums">
                    {Math.max(0, (10e9 - (bankStats.banks?.SHINHAN?.borrowed || 0)) / 1e9).toFixed(2)} Tỷ ₫
                  </b>
                </div>
              </div>
              <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-500 truncate">
                {BANK_FACILITIES?.SHINHAN?.collateral_summary || 'QSDĐ Tổng kho Nhà Bè'}
              </div>
              <div className="w-full bg-slate-100 h-1.5 rounded-full overflow-hidden">
                <div
                  className="bg-[var(--teal)] h-full rounded-full"
                  style={{ width: `${Math.min(100, ((bankStats.banks?.SHINHAN?.borrowed || 0) / 10e9) * 100)}%` }}
                ></div>
              </div>
            </div>

            {/* Thẻ Ngân hàng MB */}
            <div className="bg-white p-4 rounded-[var(--radius-lg)] border border-slate-100-slate-200/50 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[var(--teal)]"></span>
                  <span className="font-bold text-xs text-slate-900">MB (QUÂN ĐỘI)</span>
                </div>
                <span className="px-2 py-0.5 text-[11px] font-bold bg-[var(--teal-soft)] text-[var(--teal)] rounded-lg border border-[var(--teal)]/30">
                  {bankStats.banks?.MB?.activeCount || 0} KUNN vay
                </span>
              </div>
              <div>
                <div className="text-xl font-bold text-slate-900 tabular-nums">
                  {((bankStats.banks?.MB?.borrowed || 0) / 1e9).toFixed(2)}{' '}
                  <span className="text-xs font-normal text-slate-500">/ 8.0 Tỷ ₫</span>
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Khả dụng:{' '}
                  <b className="text-emerald-600 tabular-nums">
                    {Math.max(0, (8e9 - (bankStats.banks?.MB?.borrowed || 0)) / 1e9).toFixed(2)} Tỷ ₫
                  </b>
                </div>
              </div>
              <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-500 truncate">
                {BANK_FACILITIES?.MB?.collateral_summary || 'Tài sản Trạm 02 Bình Chiểu'}
              </div>
              <div className="w-full bg-slate-100 h-1.5 rounded-full overflow-hidden">
                <div
                  className="bg-[var(--teal)] h-full rounded-full"
                  style={{ width: `${Math.min(100, ((bankStats.banks?.MB?.borrowed || 0) / 8e9) * 100)}%` }}
                ></div>
              </div>
            </div>
          </div>
          {/* Thanh lọc & Tìm kiếm */}
          <div className="bg-white p-3.5 rounded-[var(--radius-lg)] border border-slate-100-slate-200/40 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-600">Lọc theo Ngân hàng:</span>
              <div className="flex rounded-[var(--radius-md)] border border-slate-200 overflow-hidden bg-slate-50 p-0.5">
                {['ALL', 'ACB', 'SHINHAN', 'MB'].map((b) => (
                  <button
                    key={b}
                    type="button"
                    onClick={() => setSelectedBankFilter(b)}
                    className={`px-3 py-1 rounded-lg font-bold transition-all cursor-pointer ${
                      selectedBankFilter === b ? 'bg-white text-teal-800' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {b === 'ALL' ? 'Tất cả NH' : b}
                  </button>
                ))}
              </div>

              <div className="h-4 w-[1px] bg-slate-200 mx-1"></div>

              <span className="font-semibold text-slate-600">Trạng thái:</span>
              <div className="flex rounded-[var(--radius-md)] border border-slate-200 overflow-hidden bg-slate-50 p-0.5">
                {[
                  { key: 'ACTIVE', label: 'Đang vay' },
                  { key: 'PAID', label: 'Đã tất toán' },
                  { key: 'ALL', label: 'Tất cả' },
                ].map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => setSelectedStatusFilter(s.key)}
                    className={`px-3 py-1 rounded-lg font-bold transition-all cursor-pointer ${
                      selectedStatusFilter === s.key ? 'bg-white text-teal-800' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              <div className="h-4 w-[1px] bg-slate-200 mx-1"></div>

              <span className="font-semibold text-slate-600">Kỳ hạn:</span>
              <select
                value={dueTermFilter}
                onChange={(e) => setDueTermFilter(e.target.value)}
                className="px-2.5 py-1 bg-white border border-slate-300 rounded-[var(--radius-md)] font-semibold text-slate-800 focus:outline-none"
              >
                <option value="ALL">Mọi thời hạn</option>
                <option value="DUE_7">⚠️ Đáo hạn trong ≤ 7 ngày (Khẩn cấp)</option>
                <option value="DUE_30">⚡ Đáo hạn trong ≤ 30 ngày</option>
              </select>
            </div>

            <div className="text-[11px] text-slate-500 font-medium">
              Hiển thị <b>{filteredLoans.length}</b> / {(Array.isArray(bankLoans) ? bankLoans : []).length} khế ước
            </div>
          </div>

          {/* Bảng Danh sách KUNN */}
          <div className="bg-white border border-slate-100 rounded-[var(--radius-lg)]-slate-200/50 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200/80">
                  <tr>
                    <th className="py-3 px-3.5">Số KUNN & Ngân Hàng</th>
                    <th className="py-3 px-3.5">Thời Hạn & Đếm Ngược</th>
                    <th className="py-3 px-3.5 text-right">Số Tiền Gốc (VNĐ)</th>
                    <th className="py-3 px-3.5 text-right">Lãi Suất & Lãi Dự Kiến</th>
                    <th className="py-3 px-3.5 text-right">Tổng Phải Trả</th>
                    <th className="py-3 px-3.5">Tài Sản ĐB & Mục Đích</th>
                    <th className="py-3 px-3.5 text-center">Trạng Thái</th>
                    <th className="py-3 px-3.5 text-center">Thao Tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredLoans.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-12 text-center text-slate-400">
                        <div className="flex flex-col items-center justify-center gap-2">
                          <i className="ph ph-bank text-2xl text-slate-300"></i>
                          <span className="font-semibold text-slate-600">Không có khế ước nhận nợ nào phù hợp bộ lọc</span>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    filteredLoans.map((loan) => {
                      const daysLeft = typeof calculateLoanDaysLeft === 'function' ? calculateLoanDaysLeft(loan.due_date) : 999;
                      const interestEst = typeof calculateLoanInterest === 'function'
                        ? calculateLoanInterest(
                            loan.principal_amount,
                            loan.interest_rate_yearly,
                            loan.disbursement_date,
                            loan.due_date
                          )
                        : 0;
                      const totalDue = Number(loan.principal_amount || 0) + interestEst;
                      const isDueSoon = loan.status === 'ACTIVE' && daysLeft <= 7;

                      return (
                        <tr
                          key={loan.id}
                          className={`hover:bg-slate-50/70 transition-colors ${
                            isDueSoon ? 'bg-red-50/30' : ''
                          }`}
                        >
                          <td className="py-3.5 px-3.5 font-medium">
                            <div className="font-bold text-slate-900 flex items-center gap-1.5 font-mono">
                              <i className="ph ph-file-text text-teal-600"></i>
                              {loan.contract_no}
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1">
                              <span
                                className={`w-2 h-2 rounded-full ${
                                  loan.bank_name === 'ACB'
                                    ? 'bg-[var(--teal)]'
                                    : loan.bank_name === 'SHINHAN'
                                    ? 'bg-[var(--teal)]'
                                    : 'bg-[var(--teal)]'
                                }`}
                              ></span>
                              <b className="text-slate-700">{loan.bank_name}</b> - {BANK_FACILITIES?.[loan.bank_name]?.branch || ''}
                            </div>
                          </td>

                          <td className="py-3.5 px-3.5 whitespace-nowrap">
                            <div className="text-slate-700 text-[11px]">
                              {loan.disbursement_date} &rarr; <b>{loan.due_date}</b>
                            </div>
                            <div className="mt-1">
                              {['SETTLED', 'PAID', 'CLOSED'].includes(String(loan.status || '').toUpperCase()) ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-semibold bg-slate-100 text-slate-600">
                                  <i className="ph ph-check"></i> Đã tất toán
                                </span>
                              ) : daysLeft < 0 ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-red-600 text-white">
                                  <i className="ph ph-warning"></i> Quá hạn {Math.abs(daysLeft)} ngày
                                </span>
                              ) : daysLeft <= 7 ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-red-100 text-red-700 border border-red-300">
                                  <i className="ph ph-clock-countdown"></i> Còn {daysLeft} ngày (Gấp)
                                </span>
                              ) : daysLeft <= 30 ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                                  <i className="ph ph-clock"></i> Còn {daysLeft} ngày
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  <i className="ph ph-calendar-check"></i> Còn {daysLeft} ngày
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="py-3.5 px-3.5 text-right font-bold text-slate-900 tabular-nums">
                            {formatVND(loan.principal_amount)} ₫
                          </td>

                          <td className="py-3.5 px-3.5 text-right tabular-nums">
                            <div className="font-semibold text-teal-700">{loan.interest_rate_yearly}%/năm</div>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              ~{formatVND(interestEst)} ₫
                            </div>
                          </td>

                          <td className="py-3.5 px-3.5 text-right font-bold text-slate-900 tabular-nums">
                            {formatVND(totalDue)} ₫
                          </td>

                          <td className="py-3.5 px-3.5 max-w-xs">
                            <div className="text-[11px] font-medium text-slate-800 truncate" title={loan.purpose_note}>
                              {loan.purpose_note}
                            </div>
                            <div className="text-[11px] text-slate-500 italic truncate mt-0.5" title={loan.collateral_note}>
                              ĐB: {loan.collateral_note}
                            </div>
                          </td>

                          <td className="py-3.5 px-3.5 text-center whitespace-nowrap">
                            {loan.status === 'ACTIVE' ? (
                              <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                                Đang vay
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                Đã tất toán
                              </span>
                            )}
                          </td>

                          <td className="py-3.5 px-3.5 text-center whitespace-nowrap">
                            <div className="flex items-center justify-center gap-1.5">
                              {loan.status === 'ACTIVE' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setSettleModalLoan(loan)}
                                    className="px-2.5 py-1 bg-[#0D9488] hover:bg-[#0F766E] text-white rounded-lg font-bold text-[11px] transition-all flex items-center gap-1 cursor-pointer"
                                    title="Tất toán KUNN và tự động hạch toán Nợ 3411 / Có 1121"
                                  >
                                    <i className="ph ph-check"></i> Tất toán
                                  </button>
                                </>
                              )}

                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDialog({
                                    title: 'Xác nhận xóa khế ước nhận nợ',
                                    message: `Xác nhận xóa khế ước nhận nợ ${loan.contract_no} khỏi danh sách theo dõi?`,
                                    tone: 'danger',
                                    confirmLabel: 'Xóa khế ước',
                                    onConfirm: async () => {
                                      setConfirmDialog(null);
                                      try {
                                        await deleteBankLoan(loan.id);
                                      } catch (err) {
                                        notifyUiError(err?.message || 'Không thể xóa khế ước nhận nợ.');
                                      }
                                    },
                                  });
                                }}
                                className="p-1 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-[var(--radius-sm)] transition-all cursor-pointer"
                                title="Xóa khế ước này"
                              >
                                <i className="ph ph-trash text-sm"></i>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                  {filteredLoans.length > 0 && (
                    <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                      <td colSpan={2} className="py-3 px-3.5  tracking-wider text-xs">
                        TỔNG CỘNG KHẾ ƯỚC ({filteredLoans.length} KUNN)
                      </td>
                      <td className="py-3 px-3.5 text-right tabular-nums font-bold text-teal-900 text-sm">
                        {formatVND(filteredLoans.reduce((s, l) => s + Number(l.principal_amount || 0), 0))} ₫
                      </td>
                      <td className="py-3 px-3.5 text-right tabular-nums font-bold text-amber-700">
                        {formatVND(
                          filteredLoans.reduce(
                            (s, l) =>
                              s +
                              (typeof calculateLoanInterest === 'function'
                                ? calculateLoanInterest(l.principal_amount, l.interest_rate_yearly, l.disbursement_date, l.due_date)
                                : 0),
                            0
                          )
                        )}{' '}
                        ₫
                      </td>
                      <td className="py-3 px-3.5 text-right tabular-nums font-bold text-slate-900 text-sm">
                        {formatVND(
                          filteredLoans.reduce(
                            (s, l) =>
                              s +
                              Number(l.principal_amount || 0) +
                              (typeof calculateLoanInterest === 'function'
                                ? calculateLoanInterest(l.principal_amount, l.interest_rate_yearly, l.disbursement_date, l.due_date)
                                : 0),
                            0
                          )
                        )}{' '}
                        ₫
                      </td>
                      <td colSpan={3} className="py-3 px-3.5 text-xs text-slate-500 font-normal italic">
                        Quản lý hạn mức & kế hoạch trả nợ vay ngân hàng (Thông tư 99/2025)
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* NỘI DUNG SUBTAB 2: DỰ BÁO DÒNG TIỀN 14 NGÀY (CASHFLOW FORECAST) */}
      {activeSubTab === 'forecast' && (
        <div className="space-y-4">
          {/* Banner Tình Trạng Thanh Khoản */}
          <div
            className={`p-4 rounded-[var(--radius-lg)] border flex flex-col md:flex-row md:items-center justify-between gap-3 ${
              cashflowForecast.isLiquiditySafe
                ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                : 'bg-red-50/70 border-red-200 text-red-900'
            }`}
          >
            <div className="flex items-start gap-3">
              <span
                className={`p-2 rounded-[var(--radius-md)] text-lg ${
                  cashflowForecast.isLiquiditySafe ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'
                }`}
              >
                <i className={`ph ${cashflowForecast.isLiquiditySafe ? 'ph-shield-check' : 'ph-warning-octagon'}`}></i>
              </span>
              <div>
                <h3 className="font-bold text-sm">
                  {cashflowForecast.isLiquiditySafe
                    ? 'Thanh Khoản An Toàn — Đủ Năng Lực Nhập 03 Xe Bồn Xăng Dầu (16.000L - 24.000L)'
                    : 'Cảnh Báo Áp Lực Dòng Tiền — Nguy Cơ Thiếu Hụt Tiền Thanh Toán KUNN & Nhập Hàng'}
                </h3>
                <p className="text-xs opacity-90 mt-0.5">
                  Dự kiến vị thế tiền ròng cuối kỳ 14 ngày:{' '}
                  <b>{formatVND(cashflowForecast.netCashPosition)} ₫</b> (Tồn đầu kỳ + Tổng thu 14 ngày - Tổng chi KUNN & Hàng).
                </p>
              </div>
            </div>

            <div className="text-right">
              <span className="text-[11px] block font-semibold opacity-75">Vị thế tiền ròng (14 ngày):</span>
              <span className="text-lg font-bold">
                {(cashflowForecast.netCashPosition / 1e9).toFixed(2)} Tỷ ₫
              </span>
            </div>
          </div>

          {/* Cân Đối 2 Khối Nguồn Tiền Vào & Dòng Tiền Ra */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Cột Trái: Nguồn Tiền Vào Dự Kiến (Inflow) */}
            <div className="bg-white p-5 rounded-[var(--radius-lg)] border border-slate-100-slate-200/50 space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <span className="p-1.5 bg-emerald-100 text-emerald-700 rounded-[var(--radius-md)]">
                    <i className="ph ph-arrow-down-left text-sm"></i>
                  </span>
                  <h4 className="font-bold text-slate-900 text-sm">1. Nguồn Tiền Vào Dự Kiến (14 Ngày)</h4>
                </div>
                <span className="text-xs font-bold text-emerald-600">
                  +{(cashflowForecast.totalAvailableResources / 1e9).toFixed(2)} Tỷ ₫
                </span>
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between p-2.5 bg-slate-50 rounded-[var(--radius-md)]">
                  <div>
                    <span className="font-semibold text-slate-800">Tồn quỹ tiền mặt tại két trạm (TK 1111)</span>
                    <p className="text-[11px] text-slate-500">Chốt ca thực tế tại CHXD 01 Tô Ký & CHXD 02 Thiên An</p>
                  </div>
                  <b className="text-slate-900 text-[13px] tabular-nums">
                    {cashflowForecast.cashInSafe1111 === null ? 'Chưa có dữ liệu' : `${formatVND(cashflowForecast.cashInSafe1111)} ₫`}
                  </b>
                </div>

                <div className="flex items-center justify-between p-2.5 bg-slate-50 rounded-[var(--radius-md)]">
                  <div>
                    <span className="font-semibold text-slate-800">Số dư tiền gửi ngân hàng khả dụng (TK 1121)</span>
                    <p className="text-[11px] text-slate-500">Số dư tài khoản ngân hàng theo sổ cái</p>
                  </div>
                  <b className="text-slate-900 text-[13px] tabular-nums">
                    {cashflowForecast.bankCash1121 === null ? 'Chưa có dữ liệu' : `${formatVND(cashflowForecast.bankCash1121)} ₫`}
                  </b>
                </div>

                <div className="flex items-center justify-between p-2.5 bg-slate-50 rounded-[var(--radius-md)]">
                  <div>
                    <span className="font-semibold text-slate-800">Thu nợ khách hàng B2B theo hợp đồng (TK 131)</span>
                    <p className="text-[11px] text-slate-500">Ước tính thu 45% tổng dư nợ hiện tại trong 14 ngày tới</p>
                  </div>
                  <b className="text-emerald-600 text-[13px] tabular-nums">
                    +{formatVND(cashflowForecast.expectedB2BCollections14Days)} ₫
                  </b>
                </div>

                <div className="flex items-center justify-between p-2.5 bg-slate-50 rounded-[var(--radius-md)]">
                  <div>
                    <span className="font-semibold text-slate-800">Doanh thu bán lẻ tại cột bơm 14 ngày tới</span>
                    <p className="text-[11px] text-slate-500">Ước tính theo sản lượng bình quân 14 ca giao ban gần nhất</p>
                  </div>
                  <b className="text-emerald-600 text-[13px] tabular-nums">
                    +{formatVND(cashflowForecast.expectedRetailRev14Days)} ₫
                  </b>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 flex justify-between items-center text-xs font-bold text-slate-900">
                <span>Tổng nguồn khả dụng:</span>
                <span className="text-emerald-700 text-sm tabular-nums">
                  {formatVND(cashflowForecast.totalAvailableResources)} ₫
                </span>
              </div>
            </div>

            {/* Cột Phải: Dòng Tiền Ra Dự Kiến (Outflow) */}
            <div className="bg-white p-5 rounded-[var(--radius-lg)] border border-slate-100-slate-200/50 space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <span className="p-1.5 bg-rose-100 text-rose-700 rounded-[var(--radius-md)]">
                    <i className="ph ph-arrow-up-right text-sm"></i>
                  </span>
                  <h4 className="font-bold text-slate-900 text-sm">2. Dòng Tiền Phải Chi Trả (14 Ngày)</h4>
                </div>
                <span className="text-xs font-bold text-rose-600">
                  -{(cashflowForecast.totalOutflow14Days / 1e9).toFixed(2)} Tỷ ₫
                </span>
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between p-2.5 bg-rose-50/50 rounded-[var(--radius-md)] border border-rose-100">
                  <div>
                    <span className="font-semibold text-slate-900">Gốc & Lãi KUNN đáo hạn trong 14 ngày (TK 3411)</span>
                    <p className="text-[11px] text-slate-500">
                      Gốc: {formatVND(cashflowForecast.maturingLoanPrincipal)} ₫ + Lãi: ~
                      {formatVND(cashflowForecast.maturingLoanInterest)} ₫ ({cashflowForecast.maturingLoans14Days?.length || 0} khế ước)
                    </p>
                  </div>
                  <b className="text-rose-700 text-[13px] tabular-nums">
                    -{formatVND(cashflowForecast.totalLoanRepayments)} ₫
                  </b>
                </div>

                <div className="flex items-center justify-between p-2.5 bg-slate-50 rounded-[var(--radius-md)]">
                  <div>
                    <span className="font-semibold text-slate-800">Công nợ nhà cung cấp đầu mối xăng dầu (TK 331)</span>
                    <p className="text-[11px] text-slate-500">Tổng hợp từ hóa đơn mua chưa thanh toán / số dư TK 331 thực tế</p>
                  </div>
                  <b className="text-rose-600 text-[13px] tabular-nums">
                    {cashflowForecast.supplierPayables14Days === null
                      ? 'Chưa có dữ liệu'
                      : `-${formatVND(cashflowForecast.supplierPayables14Days)} ₫`}
                  </b>
                </div>

                <div className="flex items-center justify-between p-2.5 bg-slate-50 rounded-[var(--radius-md)]">
                  <div>
                    <span className="font-semibold text-slate-800">Chi phí vận hành cố định dự kiến (OpEx 14 ngày)</span>
                    <p className="text-[11px] text-slate-500">Ước tính từ chi phí 641/642 thực tế trên sổ cái</p>
                  </div>
                  <b className="text-rose-600 text-[13px] tabular-nums">
                    {cashflowForecast.fixedOpEx14Days === null
                      ? 'Chưa có dữ liệu'
                      : `-${formatVND(cashflowForecast.fixedOpEx14Days)} ₫`}
                  </b>
                </div>

                <div className="p-2.5 bg-amber-50 rounded-[var(--radius-md)] border border-amber-200 text-amber-800 text-[11px]">
                  <i className="ph ph-lightbulb mr-1"></i>
                  <b>Khuyến nghị điều hành:</b> Khi có KUNN đáo hạn lớn, ưu tiên đôn đốc thu nợ B2B và sử dụng hạn mức
                  tín dụng dự phòng tại ngân hàng MB (còn {((bankStats.banks?.MB?.limit || 8e9) - (bankStats.banks?.MB?.borrowed || 0)) / 1e9} Tỷ ₫)
                  để cân đối thanh khoản.
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 flex justify-between items-center text-xs font-bold text-slate-900">
                <span>Tổng dòng tiền ra:</span>
                <span className="text-rose-700 text-sm tabular-nums">
                  -{formatVND(cashflowForecast.totalOutflow14Days)} ₫
                </span>
              </div>
            </div>
          </div>

          {/* Bảng Lịch Trình Chi Tiết Dòng Tiền 14 Ngày */}
          <div className="bg-white border border-slate-100 rounded-[var(--radius-lg)]-slate-200/50 overflow-hidden space-y-3 p-4">
            <div className="flex items-center justify-between">
              <div>
                <h4 className="font-bold text-slate-900 text-sm">Lịch Trình Dự Báo Dòng Tiền Từng Ngày (Day 1 - Day 14)</h4>
                <p className="text-xs text-slate-500">Theo dõi số dư luỹ kế cuối ngày để chủ động kế hoạch điều tiền</p>
              </div>
              <span className="text-xs text-slate-500 font-semibold">Đơn vị: VNĐ</span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200/80">
                  <tr>
                    <th className="py-2.5 px-3">Ngày</th>
                    <th className="py-2.5 px-3 text-right">Số Dư Đầu Ngày</th>
                    <th className="py-2.5 px-3 text-right text-emerald-700">Dòng Tiền Vào (+)</th>
                    <th className="py-2.5 px-3 text-right text-rose-700">Dòng Tiền Ra (-)</th>
                    <th className="py-2.5 px-3 text-right">Số Dư Cuối Ngày</th>
                    <th className="py-2.5 px-3">Ghi Chú Nghiệp Vụ Phát Sinh</th>
                    <th className="py-2.5 px-3 text-center">Trạng Thái</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(cashflowForecast.dailySchedule || []).map((row) => (
                    <tr
                      key={row.day}
                      className={`hover:bg-slate-50/70 transition-colors ${
                        row.isWarning ? 'bg-amber-50/30' : ''
                      }`}
                    >
                      <td className="py-2.5 px-3 font-semibold text-slate-800 whitespace-nowrap">
                        {row.dayName}
                        <span className="text-[11px] text-slate-400 block font-mono">{row.dateStr}</span>
                      </td>

                      <td className="py-2.5 px-3 text-right font-mono text-slate-600 tabular-nums">
                        {formatVND(Math.round(row.opening))} ₫
                      </td>

                      <td className="py-2.5 px-3 text-right font-mono font-semibold text-emerald-600 tabular-nums">
                        +{formatVND(row.inflow)} ₫
                      </td>

                      <td className="py-2.5 px-3 text-right font-mono font-semibold text-rose-600 tabular-nums">
                        {row.outflow > 0 ? `-${formatVND(row.outflow)} ₫` : '—'}
                      </td>

                      <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900 tabular-nums">
                        {formatVND(Math.round(row.closing))} ₫
                      </td>

                      <td className="py-2.5 px-3">
                        <div className="flex flex-wrap items-center gap-1">
                          {row.loanDueCount > 0 && (
                            <span className="px-1.5 py-0.5 rounded text-[11px] font-bold bg-red-100 text-red-700">
                              Đáo hạn {row.loanDueCount} KUNN ({(row.dueLoans || []).map((l) => l.contract_no).join(', ')})
                            </span>
                          )}
                          {row.hasTankerPayment && (
                            <span className="px-1.5 py-0.5 rounded text-[11px] font-semibold bg-[var(--teal-soft)] text-[var(--teal)]">
                              Thanh toán xe bồn
                            </span>
                          )}
                          {!row.loanDueCount && !row.hasTankerPayment && (
                            <span className="text-slate-400 text-[11px]">Bán lẻ & chi phí thông thường</span>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        {row.closing >= 2000000000 ? (
                          <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-emerald-100 text-emerald-800">
                            An Toàn
                          </span>
                        ) : row.closing >= 1000000000 ? (
                          <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-amber-100 text-amber-800">
                            Cân Đối
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-red-600 text-white">
                            Căng Thẳng
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* NỘI DUNG SUBTAB 3: SỔ CHI TIẾT TÀI KHOẢN 341 / 3411 / 3412 */}
      {activeSubTab === 'ledger_3411' && (
        <div className="space-y-4">
          <div className="bg-white p-4 rounded-[var(--radius-lg)] border border-slate-100-slate-200/50 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-900 text-sm">
                  Sổ Cái &amp; Sổ Chi Tiết Nhóm Tài Khoản 341 — Vay Và Nợ Thuê Tài Chính
                </h3>
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-xs font-bold text-slate-700 font-mono">
                Tài khoản: 341 / 3411 / 3412
              </span>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/70">
                <div className="text-[11px] text-slate-500">Số dư Có đầu kỳ (341*)</div>
                <div className="font-bold text-slate-900 tabular-nums mt-0.5">{formatVND(loanLedgerSummary.opening)} ₫</div>
              </div>
              <div className="p-2.5 rounded-lg bg-amber-50/70 border border-amber-200/70">
                <div className="text-[11px] text-amber-800">Phát sinh Có (Vay thêm)</div>
                <div className="font-bold text-amber-900 tabular-nums mt-0.5">+{formatVND(loanLedgerSummary.borrowedInPeriod)} ₫</div>
              </div>
              <div className="p-2.5 rounded-lg bg-emerald-50/70 border border-emerald-200/70">
                <div className="text-[11px] text-emerald-800">Phát sinh Nợ (Trả gốc)</div>
                <div className="font-bold text-emerald-900 tabular-nums mt-0.5">-{formatVND(loanLedgerSummary.repaidInPeriod)} ₫</div>
              </div>
              <div className="p-2.5 rounded-lg bg-teal-50/80 border border-teal-200">
                <div className="text-[11px] text-teal-800 font-semibold">Số dư Có cuối kỳ (341*)</div>
                <div className="font-bold text-teal-900 tabular-nums mt-0.5">{formatVND(loanLedgerSummary.closing)} ₫</div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200/80">
                  <tr>
                    <th className="py-2.5 px-3">Ngày Hạch Toán</th>
                    <th className="py-2.5 px-3">Số Chứng Từ</th>
                    <th className="py-2.5 px-3">Trạm / Phân Hệ</th>
                    <th className="py-2.5 px-3">Diễn Giải Nghiệp Vụ</th>
                    <th className="py-2.5 px-3 text-center">TK Nợ</th>
                    <th className="py-2.5 px-3 text-center">TK Có</th>
                    <th className="py-2.5 px-3 text-right">Số Tiền (VNĐ)</th>
                    <th className="py-2.5 px-3">Đối Tác / Ngân Hàng</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr className="bg-slate-50/80 font-semibold text-slate-800">
                    <td className="py-2.5 px-3 font-mono text-slate-500">Đầu kỳ</td>
                    <td className="py-2.5 px-3 font-mono text-slate-500">SDDK-341</td>
                    <td className="py-2.5 px-3 text-slate-500">Sổ cái</td>
                    <td className="py-2.5 px-3">Số dư nợ vay đầu kỳ (nhóm TK 341*)</td>
                    <td className="py-2.5 px-3 text-center font-mono">—</td>
                    <td className="py-2.5 px-3 text-center font-mono">341*</td>
                    <td className="py-2.5 px-3 text-right tabular-nums font-bold">
                      {formatVND(loanLedgerSummary.opening)} ₫
                    </td>
                    <td className="py-2.5 px-3 text-slate-500">—</td>
                  </tr>
                  {tk3411Entries.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-400 italic">
                        Chưa có bút toán phát sinh nào trên nhóm tài khoản 341 trong kỳ hiện tại.
                      </td>
                    </tr>
                  ) : (
                    tk3411Entries.map((je, idx) => (
                      <tr key={je.id || idx} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-2.5 px-3 font-mono text-slate-600">{je.entry_date}</td>
                        <td className="py-2.5 px-3 font-bold font-mono">
                          <button
                            type="button"
                            onClick={() => setEditVoucherTarget({ id: je.voucher_id || null, no: je.voucher_no })}
                            title="Bấm để Xem / Bỏ ghi / Sửa chứng từ kiểu MISA"
                            className="text-teal-700 hover:underline cursor-pointer"
                          >
                            {je.voucher_no}
                          </button>
                        </td>
                        <td className="py-2.5 px-3 text-slate-500">{je.station_code || 'VP'}</td>
                        <td className="py-2.5 px-3 font-medium text-slate-800">{je.description}</td>
                        <td className="py-2.5 px-3 text-center font-bold font-mono text-slate-900">{je.debit_account}</td>
                        <td className="py-2.5 px-3 text-center font-bold font-mono text-slate-900">{je.credit_account}</td>
                        <td className="py-2.5 px-3 text-right font-bold text-slate-900 tabular-nums">
                          {formatVND(je.amount)} ₫
                        </td>
                        <td className="py-2.5 px-3 text-slate-700 font-medium">
                          {(je.partner_id && partnerNameById.get(String(je.partner_id))) || je.partner_name || '—'}
                        </td>
                      </tr>
                    ))
                  )}
                  <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                    <td colSpan={6} className="py-2.5 px-3 tracking-wider text-xs">
                      SỐ DƯ NỢ VAY CUỐI KỲ (NHÓM TK 341*)
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                      {formatVND(loanLedgerSummary.closing)} ₫
                    </td>
                    <td></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      </ErpProcessHub>

      {/* MODAL BÁO CÓ (BC) / ỦY NHIỆM CHI (BN) */}
      {bankModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-2xl w-full border border-slate-100 overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-[#F4FAF9]/60">
              <h3 className="text-sm font-bold text-slate-900">
                {bankModal.isMultiB2B
                  ? 'Thu Tiền Nhiều Khách Hàng B2B (Giấy Báo Có)'
                  : bankModal.voucher_type === 'BC'
                  ? 'Lập Giấy Báo Có Ngân Hàng (BC)'
                  : 'Lập Ủy Nhiệm Chi / Giấy Báo Nợ (UNC / BN)'}
              </h3>
              <button type="button" onClick={() => setBankModal(null)} className="text-slate-400 hover:text-slate-700 p-1">
                <i className="ph ph-x text-lg" />
              </button>
            </div>

            <form onSubmit={handleSaveBankVoucher} className="p-6 space-y-4 text-xs overflow-y-auto">
              {bankModalError && (
                <div className="p-3 rounded-[var(--radius-md)] bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
                  {bankModalError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Tài khoản Ngân hàng (1121) *</label>
                  <select
                    value={bankModal.bank_account}
                    onChange={(e) => setBankModal((p) => ({ ...p, bank_account: e.target.value }))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold text-[var(--teal)]"
                  >
                    {bankAccountsList.map((b) => (
                      <option key={b.code} value={b.code}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Ngày hạch toán *</label>
                  <input
                    type="date"
                    required
                    value={bankModal.voucher_date}
                    onChange={(e) => setBankModal((p) => ({ ...p, voucher_date: e.target.value }))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold"
                  />
                </div>
              </div>

              {bankModal.isMultiB2B ? (
                <div className="border border-slate-200 rounded-[var(--radius-md)] overflow-hidden max-h-64 overflow-y-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        <th className="p-2.5">Chọn</th>
                        <th className="p-2.5">Khách hàng B2B</th>
                        <th className="p-2.5 text-right">Dư nợ hiện tại</th>
                        <th className="p-2.5 text-right">Số tiền thu</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {multiB2BRows.map((row, idx) => (
                        <tr key={row.customer_id}>
                          <td className="p-2.5">
                            <input
                              type="checkbox"
                              checked={row.selected}
                              onChange={(e) =>
                                setMultiB2BRows((prev) =>
                                  prev.map((it, i) => (i === idx ? { ...it, selected: e.target.checked } : it))
                                )
                              }
                            />
                          </td>
                          <td className="p-2.5 font-semibold text-slate-800">{row.company_name}</td>
                          <td className="p-2.5 text-right font-mono tabular-nums">{formatVND(row.current_debt)} ₫</td>
                          <td className="p-2.5 text-right">
                            <CurrencyInput
                              min={0}
                              value={row.pay_amount}
                              onChange={(val) =>
                                setMultiB2BRows((prev) =>
                                  prev.map((it, i) => (i === idx ? { ...it, pay_amount: val } : it))
                                )
                              }
                              className="w-32 px-2 py-1 border border-slate-200 rounded font-mono font-bold"
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-600 mb-1">Loại nghiệp vụ</label>
                      <select
                        value={bankModal.presetId}
                        onChange={(e) => {
                          const presets = bankModal.voucher_type === 'BC' ? BANK_RECEIPT_PRESETS : BANK_PAYMENT_PRESETS;
                          const found = presets.find((p) => p.id === e.target.value);
                          setBankModal((p) => ({
                            ...p,
                            presetId: e.target.value,
                            contra_account: found?.contra || p.contra_account,
                            reason: p.request_id ? p.reason : found?.desc || p.reason,
                          }));
                        }}
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-semibold"
                      >
                        {(bankModal.voucher_type === 'BC' ? BANK_RECEIPT_PRESETS.filter((p) => !p.isMultiB2B) : BANK_PAYMENT_PRESETS).map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-600 mb-1">TK Đối ứng *</label>
                      <SearchableSelect
                        value={bankModal.contra_account}
                        searchPlaceholder="Gõ mã hoặc tên tài khoản..."
                        dropdownMinWidth={300}
                        options={TT99_CHART_OF_ACCOUNTS.map((acc) => ({
                          value: acc.code,
                          label: `${acc.code} — ${acc.name}`,
                        }))}
                        onChange={(val) => setBankModal((p) => ({ ...p, contra_account: val }))}
                        className="font-mono font-bold py-2 bg-slate-50"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-600 mb-1">Đối tượng (KH / NCC / Nhân sự)</label>
                      <input
                        type="text"
                        list="bank-partner-datalist"
                        value={bankModal.partner_name}
                        onChange={(e) => {
                          const val = e.target.value;
                          const match = combinedPartners.find((p) => p.name === val);
                          setBankModal((p) => ({ ...p, partner_name: val, partner_tax_code: match?.taxCode || p.partner_tax_code }));
                        }}
                        placeholder="Chọn hoặc nhập tên đối tác..."
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)]"
                      />
                      <datalist id="bank-partner-datalist">
                        {combinedPartners.map((p, i) => (
                          <option key={i} value={p.name}>
                            {p.typeLabel} {p.taxCode ? `- MST: ${p.taxCode}` : ''}
                          </option>
                        ))}
                      </datalist>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-600 mb-1">Số tiền (VNĐ) *</label>
                      <CurrencyInput
                        min={1}
                        required
                        value={bankModal.amount}
                        onChange={(val) => setBankModal((p) => ({ ...p, amount: val }))}
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-sm"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Nội dung / Diễn giải *</label>
                    <input
                      type="text"
                      required
                      value={bankModal.reason}
                      onChange={(e) => setBankModal((p) => ({ ...p, reason: e.target.value }))}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)]"
                    />
                  </div>
                </>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button type="button" onClick={() => setBankModal(null)} className="px-4 py-2 bg-slate-100 rounded-[var(--radius-md)] font-semibold">
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={isSavingBankVoucher}
                  className="px-5 py-2 bg-[#0F294A] hover:bg-[#12355B] text-white rounded-[var(--radius-md)] font-bold"
                >
                  {isSavingBankVoucher ? 'Đang ghi sổ...' : 'Xác nhận & Ghi sổ'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL CHUYỂN TIỀN NỘI BỘ (1 CHỨNG TỪ DUY NHẤT — CHỐNG GHI TRÙNG) */}
      {transferModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-lg w-full border border-slate-100 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-[#F4FAF9]/60">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Chuyển Tiền Nội Bộ (1 Chứng Từ Duy Nhất)</h3>
                <p className="text-[11px] text-slate-500">Nộp tiền mặt két → NH, rút NH → két, hoặc chuyển giữa 2 TK NH</p>
              </div>
              <button type="button" onClick={() => setTransferModal(null)} className="text-slate-400 hover:text-slate-700 p-1">
                <i className="ph ph-x text-lg" />
              </button>
            </div>
            <form onSubmit={handleSaveInternalTransfer} className="p-6 space-y-4 text-xs">
              {transferError && (
                <div className="p-3 rounded-[var(--radius-md)] bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
                  {transferError}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Tài khoản Nguồn (Ghi Có) *</label>
                  <select
                    value={transferModal.from_account}
                    onChange={(e) => setTransferModal((p) => ({ ...p, from_account: e.target.value }))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold text-rose-700"
                  >
                    {allTransferAccounts.map((acc) => (
                      <option key={acc.code} value={acc.code}>
                        {acc.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Tài khoản Đích (Ghi Nợ) *</label>
                  <select
                    value={transferModal.to_account}
                    onChange={(e) => setTransferModal((p) => ({ ...p, to_account: e.target.value }))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold text-emerald-700"
                  >
                    {allTransferAccounts.map((acc) => (
                      <option key={acc.code} value={acc.code}>
                        {acc.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Ngày chuyển *</label>
                  <input
                    type="date"
                    required
                    value={transferModal.voucher_date}
                    onChange={(e) => setTransferModal((p) => ({ ...p, voucher_date: e.target.value }))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Số tiền chuyển (VNĐ) *</label>
                  <CurrencyInput
                    min={1}
                    required
                    value={transferModal.amount}
                    onChange={(val) => setTransferModal((p) => ({ ...p, amount: val }))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Diễn giải chuyển nội bộ</label>
                <input
                  type="text"
                  required
                  value={transferModal.reason}
                  onChange={(e) => setTransferModal((p) => ({ ...p, reason: e.target.value }))}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)]"
                />
              </div>
              <div className="p-3 rounded-[var(--radius-md)] bg-teal-50/70 border border-teal-200 text-[11px] text-teal-900 font-mono">
                Định khoản 1 chứng từ duy nhất: <b>Nợ {transferModal.to_account} / Có {transferModal.from_account}</b>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button type="button" onClick={() => setTransferModal(null)} className="px-4 py-2 bg-slate-100 rounded-[var(--radius-md)] font-semibold">
                  Hủy
                </button>
                <button type="submit" className="px-5 py-2 bg-[#0D9488] hover:bg-teal-700 text-white rounded-[var(--radius-md)] font-bold">
                  Xác nhận Chuyển nội bộ
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL IN A4 GIẤY BÁO CÓ (BC) / ỦY NHIỆM CHI (UNC) */}
      <VoucherPreviewModal
        isOpen={Boolean(previewVoucherData)}
        onClose={() => setPreviewVoucherData(null)}
        voucherData={previewVoucherData}
      />

      {/* MODAL 1: LẬP KHẾ ƯỚC NHẬN NỢ MỚI (KUNN) */}
      {showAddModal && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-2xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto border border-slate-100">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-base font-bold text-slate-900">Lập Khế Ước Nhận Nợ Ngắn Hạn (KUNN Mới)</h3>
                <span className="text-xs text-slate-500">
                  Giải ngân hạn mức tín dụng lưu động để thu mua xăng dầu xe bồn
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            <form onSubmit={handleCreateLoanSubmit} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Ngân Hàng Cho Vay:</label>
                  <select
                    value={newLoanForm.bank_name}
                    onChange={(e) => {
                      const b = e.target.value;
                      setNewLoanForm({
                        ...newLoanForm,
                        bank_name: b,
                        contract_no: nextMonotonicVoucherNo({
                          voucherType: `KUNN-${b}`,
                          voucherDate: newLoanForm.disbursement_date || getTodayVN(),
                          voucherVault: (bankLoans || []).map((l) => ({ voucher_no: l?.contract_no })),
                        }).voucherNo,
                      });
                    }}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold text-slate-900 focus:bg-white focus:outline-none"
                  >
                    <option value="ACB">ACB - Ngân hàng TMCP Á Châu</option>
                    <option value="SHINHAN">SHINHAN - Ngân hàng Shinhan Việt Nam</option>
                    <option value="MB">MB - Ngân hàng TMCP Quân Đội</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Số Khế Ước Nhận Nợ (KUNN):</label>
                  <input
                    type="text"
                    required
                    value={newLoanForm.contract_no}
                    onChange={(e) => setNewLoanForm({ ...newLoanForm, contract_no: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold font-mono text-slate-900 focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              {/* Thông tin hạn mức ngân hàng được chọn */}
              <div className="p-3 bg-[var(--teal-soft)] border border-[var(--teal)]/30 rounded-[var(--radius-md)] flex items-center justify-between text-xs">
                <div>
                  <span className="font-semibold text-[var(--teal)]">
                    Hạn mức tín dụng {newLoanForm.bank_name}:
                  </span>
                  <div className="text-[11px] text-[var(--teal)] mt-0.5">
                    Đã giải ngân:{' '}
                    <b>
                      {((bankStats.banks?.[newLoanForm.bank_name]?.borrowed || 0) / 1e9).toFixed(2)} Tỷ ₫
                    </b>
                  </div>
                </div>
                <div className="text-right">
                  <span className="text-[11px] text-[var(--teal)]">Hạn mức còn khả dụng:</span>
                  <div className="font-bold text-[var(--teal)] text-sm tabular-nums">
                    {(
                      Math.max(
                        0,
                        (BANK_FACILITIES?.[newLoanForm.bank_name]?.credit_limit_total || 10e9) -
                          (bankStats.banks?.[newLoanForm.bank_name]?.borrowed || 0)
                      ) / 1e9
                    ).toFixed(2)}{' '}
                    Tỷ ₫
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Ngày Giải Ngân:</label>
                  <input
                    type="date"
                    required
                    value={newLoanForm.disbursement_date}
                    onChange={(e) => setNewLoanForm({ ...newLoanForm, disbursement_date: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-semibold text-slate-900 focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Ngày Đáo Hạn:</label>
                  <input
                    type="date"
                    required
                    value={newLoanForm.due_date}
                    onChange={(e) => setNewLoanForm({ ...newLoanForm, due_date: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-semibold text-slate-900 focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Số Tiền Gốc Vay (VNĐ):</label>
                  <CurrencyInput
                    required
                    value={newLoanForm.principal_amount}
                    onChange={(val) => setNewLoanForm({ ...newLoanForm, principal_amount: val })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold text-slate-900 focus:bg-white focus:outline-none"
                  />
                  <span className="text-[11px] text-slate-500 mt-0.5 block">
                    Bằng chữ: ~{(Number(newLoanForm.principal_amount || 0) / 1e9).toFixed(2)} Tỷ đồng
                  </span>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Lãi Suất Vay (%/năm):</label>
                  <input
                    type="number"
                    step="0.1"
                    required
                    value={newLoanForm.interest_rate_yearly}
                    onChange={(e) => setNewLoanForm({ ...newLoanForm, interest_rate_yearly: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold text-slate-900 focus:bg-white focus:outline-none"
                  />
                  <span className="text-[11px] text-slate-500 mt-0.5 block">
                    Ước tính lãi cả kỳ: ~
                    {formatVND(
                      typeof calculateLoanInterest === 'function'
                        ? calculateLoanInterest(
                            newLoanForm.principal_amount,
                            newLoanForm.interest_rate_yearly,
                            newLoanForm.disbursement_date,
                            newLoanForm.due_date
                          )
                        : 0
                    )}{' '}
                    ₫
                  </span>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Mục Đích Sử Dụng Vốn:</label>
                <input
                  type="text"
                  required
                  value={newLoanForm.purpose_note}
                  onChange={(e) => setNewLoanForm({ ...newLoanForm, purpose_note: e.target.value })}
                  placeholder="VD: Thanh toán tiền mua xăng dầu theo lô nhập xe bồn..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-slate-900 focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Biện Pháp / Tài Sản Bảo Đảm:</label>
                <input
                  type="text"
                  required
                  value={newLoanForm.collateral_note}
                  onChange={(e) => setNewLoanForm({ ...newLoanForm, collateral_note: e.target.value })}
                  placeholder="VD: Thế chấp QSDĐ Trạm 01 và bồn bể chứa ngầm..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-slate-900 focus:bg-white focus:outline-none"
                />
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 border border-slate-200 rounded-[var(--radius-md)] font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Hủy Bỏ
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-[#0D9488] hover:bg-[#0F766E] text-white rounded-[var(--radius-md)] font-bold-teal-500/10 cursor-pointer"
                >
                  Lưu & Kích Hoạt KUNN
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: TẤT TOÁN KHẾ ƯỚC NHẬN NỢ & TỰ ĐỘNG HẠCH TOÁN NỢ 3411 / CÓ 1121 */}
      {settleModalLoan && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-lg w-full p-6 space-y-4 border border-slate-100">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-base font-bold text-slate-900">Xác Nhận Tất Toán Khế Ước Nhận Nợ</h3>
                <span className="text-xs text-slate-500">Tự động sinh bút toán kế toán Nợ TK 3411 / Có TK 1121</span>
              </div>
              <button
                type="button"
                onClick={() => setSettleModalLoan(null)}
                className="p-1 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="p-3.5 bg-slate-50 rounded-[var(--radius-md)] space-y-2 border border-slate-200">
                <div className="flex justify-between">
                  <span className="text-slate-500">Số khế ước:</span>
                  <b className="text-slate-900 font-mono">{settleModalLoan.contract_no}</b>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Ngân hàng:</span>
                  <b className="text-slate-900">{settleModalLoan.bank_name}</b>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Số tiền gốc tất toán:</span>
                  <b className="text-slate-900 text-sm tabular-nums">
                    {formatVND(settleModalLoan.principal_amount)} ₫
                  </b>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Lãi suất:</span>
                  <b className="text-teal-700">{settleModalLoan.interest_rate_yearly}%/năm</b>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Chọn Tài Khoản Ngân Hàng Trích Tiền Thanh Toán:
                </label>
                <select
                  value={effectiveSettleBankAcc}
                  onChange={(e) => setSettleBankAcc(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold text-slate-900 focus:bg-white focus:outline-none"
                >
                  {bankAccountsList.map((b) => (
                    <option key={b.code} value={b.code}>{b.label}</option>
                  ))}
                </select>
              </div>

              <div className="p-3 bg-teal-50/70 border border-teal-200 rounded-[var(--radius-md)] text-[11px] text-teal-900 space-y-1">
                <div className="font-bold flex items-center gap-1 text-teal-800">
                  <i className="ph ph-scales"></i> Bút Toán Tự Động Sẽ Được Sinh Vào Sổ Cái:
                </div>
                <div className="pl-4 font-mono">
                  • Nợ TK 3411: {formatVND(settleModalLoan.principal_amount)} ₫<br />
                  • Có TK {effectiveSettleBankAcc}: {formatVND(settleModalLoan.principal_amount)} ₫
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setSettleModalLoan(null)}
                className="px-4 py-2 border border-slate-200 rounded-[var(--radius-md)] font-bold text-slate-700 hover:bg-slate-50 text-xs cursor-pointer"
              >
                Đóng
              </button>
              <button
                type="button"
                onClick={handleConfirmSettleLoan}
                className="px-5 py-2 bg-[#0D9488] hover:bg-[#0F766E] text-white rounded-[var(--radius-md)] font-bold text-xs-teal-500/10 flex items-center gap-1.5 cursor-pointer"
              >
                <i className="ph ph-check"></i> Xác Nhận Tất Toán & Ghi Sổ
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
      {/* MODAL XEM / BỎ GHI / SỬA CHỨNG TỪ CHUẨN MISA */}
      {editVoucherTarget && (
        <VoucherDetailEditModal
          voucherId={editVoucherTarget.id}
          voucherNo={editVoucherTarget.no}
          onClose={() => setEditVoucherTarget(null)}
        />
      )}
    </div>
  );
}
