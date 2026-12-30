import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { createPortal } from 'react-dom';
import * as XLSX from 'xlsx';
import { useAuth } from '../contexts/AuthContext';
import { exportExcelWithAudit, canExportReport, buildExportFooterText } from '../services/exportService';
import PrintCompanyHeader from '../components/PrintCompanyHeader';
import VoucherPreviewModal from '../components/VoucherPreviewModal';
import CurrencyInput from '../components/CurrencyInput';
import GdtInvoiceHub from '../components/GdtInvoiceHub';
import MisaReportParamBar from '../components/MisaReportParamBar';
import { fetchTrialBalanceAndTaxSummary } from '../services/reportService';
import { isSupabaseMode } from '../utils/dataMode';
import { Badge, Button } from '../components/ui/IndustrialUI';
import {
  downloadMInvoiceTemplate,
  downloadBankStatementTemplate,
} from '../utils/excelTemplateGenerator';
import { matchFuelItem, STANDARD_FUELS } from '../utils/fuelMatcher';
import { normalizeFuelKey } from '../utils/cogsEngine';
import { extractFuelMovementsFromInvoice } from '../utils/invoiceItemNormalizer';
import { parseSupplierFuelXmlInvoice } from '../utils/xmlInvoiceParser';
import {
  parseBankStatementFile,
  downloadStatementTemplateCSV,
  STANDARD_TEST_BANK_STATEMENTS,
  matchBankStatementRow,
} from '../utils/bankStatementReconcileEngine';
import { getTodayVN, getCurrentMonthVN, getLastDayOfMonth } from '../utils/vnDate';
import {
  computeAccountBalance,
  computePartnerBalances,
  getMonthDateRange,
} from '../utils/periodBalanceEngine';
import { getEffectiveChartOfAccounts } from '../utils/tt99CustomAccounts';
import { inferVatRateLabelFromAmounts } from '../utils/tt99ComplianceEngine';
import {
  useData,
  TT99_CHART_OF_ACCOUNTS,
  enrichTankMetrics,
  calculateVietnamPIT2026,
  numberToVietnameseWords,
} from '../contexts/DataContext';

const PERSONAL_DEDUCTION_2026 = 15500000;
const DEPENDENT_DEDUCTION_2026 = 6200000;
const formatNum = (num) => Number(num || 0).toLocaleString('vi-VN');

// Chuẩn hóa mã tài khoản viết gọn về mã chuẩn TT99 (giữ nguyên toàn bộ tiểu khoản doanh nghiệp như 1121-MB, 1111-CH18, 3388-HV...)
const normalizeAccountForCdps = (code) => {
  const c = String(code || '').trim().toUpperCase();
  if (!c) return '';
  if (c === '214') return '2141';
  if (c === '341') return '3411';
  if (c === '411') return '4111';
  if (c === '635') return '6351';
  return c;
};

const extractOpeningAccountsList = (openingBalances) =>
  Array.isArray(openingBalances?.accounts)
    ? openingBalances.accounts
    : Array.isArray(openingBalances)
    ? openingBalances
    : [];

export default function LedgersAndTax() {
  const { userProfile } = useAuth();
  const {
    stations,
    shiftLogs,
    tankLogs,
    lubeInventory,
    partners = [],
    creditCustomers,
    creditTransactions,
    openingBalances,
    allJournalEntries,
    xmlInputInvoices,
    outputInvoices,
    matchedDebtVouchers,
    bankReconciledIds,
    payrollRecords,
    itemsCatalog = [],
    tankBaremTables = [],
    tankDeliveries = [],
    addXmlInputInvoice,
    addOutputInvoice,
    toggleMatchDebtVoucher,
    toggleBankReconcile,
    importBankStatementBatch,
    runWeightedAverageCogsAdjustment,
    systemConfig,
    salesInvoices = [],
    saveSalesInvoices,
    postSalesInvoicesToLedger,
    createCreditCustomer,
    isPeriodLocked,
    supabase,
    isSupabaseConfigured,
    purchaseInvoices = [],
    gdtInvoices = [],
    addPurchaseInvoice,
    updatePurchaseInvoice,
    deletePurchaseInvoice,
    postPurchaseInvoiceToLedger,
    unlockPurchaseInvoice,
    requests = [],
    importFuelPurchaseXml,
    deleteOrUnlockFuelPurchaseXml,
    reconcileBankBatch,
    fixedAssets = [],
    prepaidTools = [],
    addFixedAsset,
    addPrepaidTool,
  } = useData();

  const legalInfo = systemConfig?.companyLegal || {};
  const companyLegalName = legalInfo.companyName || '';
  const companyShortName = legalInfo.shortName || legalInfo.companyName || '';
  const companyTaxCode = legalInfo.taxCode || '';
  const companyAddress = legalInfo.address || '';
  const dirName = legalInfo.signatories?.director || legalInfo.directorName || '';
  const chiefAccName = legalInfo.signatories?.chiefAccountant || legalInfo.chiefAccountantName || '';
  const preparerName = legalInfo.signatories?.preparer || userProfile?.full_name || '';

  const [activeSubTab, setActiveSubTab] = useState(() => {
    try {
      const pending = window.sessionStorage?.getItem('hsp_pending_ledger_subtab');
      if (pending) {
        window.sessionStorage.removeItem('hsp_pending_ledger_subtab');
        if (pending === 'MINVOICE_SYNC' || pending === 'PURCHASE_INVOICES' || pending === 'BANK_RECONCILE') {
          return 'GDT_HUB';
        }
        return pending;
      }
    } catch (err) { /* ignore */ }
    return isSupabaseMode() ? 'GDT_HUB' : 'TRIAL_BALANCE';
  });
  const [serverTaxSummary, setServerTaxSummary] = useState(null);
  const [serverTaxLoading, setServerTaxLoading] = useState(false);
  const [selectedLedgerAcc, setSelectedLedgerAcc] = useState('131');
  const [selectedCustomerId, setSelectedCustomerId] = useState('ALL');
  const [taxPeriod, setTaxPeriod] = useState(() => getCurrentMonthVN());
  const [tbDateFrom, setTbDateFrom] = useState('2026-01-01');
  const [tbDateTo, setTbDateTo] = useState('2026-12-31');
  const [tbStationFilter, setTbStationFilter] = useState('ALL');
  const [tbAccountFilter, setTbAccountFilter] = useState('');
  const [tbHideZero, setTbHideZero] = useState(false);
  const [periodAutoSynced, setPeriodAutoSynced] = useState(false);
  const [xmlStatusBanner, setXmlStatusBanner] = useState('');
  const [uiErrorBanner, setUiErrorBanner] = useState('');
  const [confirmDialog, setConfirmDialog] = useState(null);
  const notifyUiError = (msg) => {
    setUiErrorBanner(msg || 'Có lỗi xảy ra.');
    setTimeout(() => setUiErrorBanner(''), 7000);
  };
  const [cogsResult, setCogsResult] = useState(null);

  useEffect(() => {
    if (!isSupabaseMode()) return;
    let fromDate = tbDateFrom;
    let toDate = tbDateTo;
    if (activeSubTab !== 'TRIAL_BALANCE') {
      if (!taxPeriod || !/^\d{4}-\d{2}$/.test(taxPeriod)) return;
      const range = getMonthDateRange(taxPeriod);
      fromDate = range.fromDate;
      toDate = range.toDate;
    }
    if (!fromDate || !toDate) return;
    let cancelled = false;
    setServerTaxLoading(true);
    fetchTrialBalanceAndTaxSummary({ periodFrom: fromDate, periodTo: toDate })
      .then((res) => {
        if (!cancelled && !res?.error && res?.data) {
          setServerTaxSummary(res.data);
        }
      })
      .finally(() => {
        if (!cancelled) setServerTaxLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [taxPeriod, tbDateFrom, tbDateTo, activeSubTab]);

  // State Tờ khai thuế 01/GTGT & TNCN/TNDN (Tự động chọn TT 80/2021 cho kỳ <= 06/2026 và TT 89/2026 từ 01/07/2026)
  const [vatPeriodType, setVatPeriodType] = useState('MONTH'); // 'MONTH' | 'QUARTER'
  const [vatQuarter, setVatQuarter] = useState('Q1-2026');
  const [vatBox22Override, setVatBox22Override] = useState(null);
  const [isEditingBox22, setIsEditingBox22] = useState(false);
  const [showVatA4Modal, setShowVatA4Modal] = useState(false);
  const [showPitCitA4Modal, setShowPitCitA4Modal] = useState(false);

  const resolveTaxCircularForPeriod = useCallback((periodType, quarterCode, monthCode) => {
    let isTT89 = false;
    if (periodType === 'QUARTER') {
      const [qStr = 'Q4', yStr = '2026'] = String(quarterCode || 'Q4-2026').split('-');
      const yr = Number(yStr) || 2026;
      const qNum = Number(String(qStr).replace(/\D/g, '')) || 4;
      isTT89 = yr > 2026 || (yr === 2026 && qNum >= 3);
    } else {
      const ym = String(monthCode || '2026-01').slice(0, 7);
      isTT89 = ym >= '2026-07';
    }
    if (isTT89) {
      return {
        code: 'TT89',
        shortLabel: 'Thông tư 89/2026/TT-BTC',
        fullCitation: 'Thông tư số 89/2026/TT-BTC ngày 30/6/2026 của Bộ trưởng Bộ Tài chính',
        effectiveNote: 'Hiệu lực từ 01/07/2026 — thay thế Thông tư 80/2021/TT-BTC (bổ sung [32b], [34a]; TNCN kê khai theo Quý)',
      };
    }
    return {
      code: 'TT80',
      shortLabel: 'Thông tư 80/2021/TT-BTC',
      fullCitation: 'Thông tư số 80/2021/TT-BTC ngày 29/9/2021 của Bộ trưởng Bộ Tài chính',
      effectiveNote: 'Áp dụng cho kỳ tính thuế trước ngày 01/07/2026 (Q1–Q2/2026 & T01–T06/2026)',
    };
  }, []);

  const vatCircularMeta = useMemo(
    () => resolveTaxCircularForPeriod(vatPeriodType, vatQuarter, taxPeriod),
    [resolveTaxCircularForPeriod, vatPeriodType, vatQuarter, taxPeriod]
  );

  const pitCitCircularMeta = useMemo(
    () => resolveTaxCircularForPeriod('MONTH', vatQuarter, taxPeriod),
    [resolveTaxCircularForPeriod, vatQuarter, taxPeriod]
  );

  // State Drill-Down 1 chạm xem chứng từ gốc
  const [previewVoucherNo, setPreviewVoucherNo] = useState(null);

  // State Sub-Tab 10: Sổ Sách TT99 & Xuất Bản Cuối Năm
  const [activeBookTab, setActiveBookTab] = useState('CDPS'); // CDPS | NKC | SO_CAI | SO_QUY_NH | CONG_NO | NXT_KHO | TSCD_CCDC | SO_CHI_TIET_S38

  // State Sổ Chi Tiết Đa Năng Mẫu S38-DN
  const [selectedS38Account, setSelectedS38Account] = useState('131');
  const [s38PartnerFilter, setS38PartnerFilter] = useState('ALL');

  // State Quản lý Hóa đơn Đầu vào & Chi phí Mua ngoài
  const [pinvMonth, setPinvMonth] = useState('2026-01');
  const [pinvStation, setPinvStation] = useState('ALL');
  const [pinvExpenseType, setPinvExpenseType] = useState('ALL');
  const [pinvPaymentStatus, setPinvPaymentStatus] = useState('ALL');
  const [pinvSearch, setPinvSearch] = useState('');
  const [pinvActionBanner, setPinvActionBanner] = useState('');
  const [showPinvModal, setShowPinvModal] = useState(false);
  const [editingPinv, setEditingPinv] = useState(null);
  const [showUnlockPinvModal, setShowUnlockPinvModal] = useState(false);
  const [unlockingPinvId, setUnlockingPinvId] = useState(null);
  const [unlockPinvReason, setUnlockPinvReason] = useState('');
  const [pinvForm, setPinvForm] = useState({
    serial: '1C26TPL',
    invoice_no: '',
    invoice_date: '2026-11-20',
    station_id: 'ALL',
    station_code: 'VP',
    seller_name: '',
    seller_tax_code: '',
    seller_address: '',
    expense_type: 'OPERATING_641',
    debit_account: '641',
    description: '',
    pre_tax_amount: 0,
    vat_rate: 10,
    vat_amount: 0,
    total_amount: 0,
    payment_status: 'UNPAID_331',
    payment_account: '331',
    vat_deductible: true,
    tax_non_deductible_b4: false,
  });
  const [bookPeriodType, setBookPeriodType] = useState('YEAR'); // MONTH | QUARTER | YEAR | CUSTOM (mặc định YEAR để mở ra thấy ngay 100% phát sinh trong năm)
  const [bookMonth, setBookMonth] = useState('2026-01');
  const [bookQuarter, setBookQuarter] = useState('Q1-2026');
  const [bookYear, setBookYear] = useState('2026');
  const [bookFromDate, setBookFromDate] = useState('2026-01-01');
  const [bookToDate, setBookToDate] = useState('2026-01-31');
  const [bookStation, setBookStation] = useState('ALL');
  const [selectedBookAccount, setSelectedBookAccount] = useState('131');
  const [selectedCashBankBook, setSelectedCashBankBook] = useState('1111'); // 1111 (S07) | 1121 (S08)
  const [selectedPartnerSide, setSelectedPartnerSide] = useState('131'); // 131 | 331
  const [isBookPrintMode, setIsBookPrintMode] = useState(false);

  // Tự động đồng bộ tháng mặc định (bookMonth / taxPeriod / pinvMonth) theo tháng mới nhất có bút toán POSTED thực tế (chỉ chạy 1 lần)
  useEffect(() => {
    if (periodAutoSynced) return;
    const list = Array.isArray(allJournalEntries) ? allJournalEntries : [];
    const postedDates = list
      .filter((e) => (e?.doc_status || e?.status || 'POSTED') === 'POSTED')
      .map((e) => String(e?.entry_date || e?.date || '').slice(0, 7))
      .filter((ym) => /^\d{4}-\d{2}$/.test(ym))
      .sort();
    if (postedDates.length > 0) {
      const latestYm = postedDates[postedDates.length - 1];
      const yr = latestYm.slice(0, 4);
      const q = Math.ceil(Number(latestYm.slice(5, 7)) / 3);
      setBookMonth(latestYm);
      setTaxPeriod(latestYm);
      setPinvMonth(latestYm);
      setBookYear(yr);
      setBookQuarter(`Q${q}-${yr}`);
      setVatQuarter(`Q${q}-${yr}`);
      setBookFromDate(`${latestYm}-01`);
      setBookToDate(getLastDayOfMonth(latestYm));
      setPeriodAutoSynced(true);
    }
  }, [allJournalEntries, periodAutoSynced]);

  // State Import Sao kê Ngân hàng hàng loạt & Bank Reconcile Suite
  const [bankStatementRaw, setBankStatementRaw] = useState(
    '2026-11-15 | Lai tien gui khong ky han T11 Vietcombank | 485000 | 0 | 515\n2026-11-15 | Phi chuyen tien dien tu UNC dau moi | 0 | 55000 | 642'
  );
  const [bankStatementMsg, setBankStatementMsg] = useState('');
  const [reconcileBankAccount, setReconcileBankAccount] = useState('1121.VCB');
  const [reconcileBankRows, setReconcileBankRows] = useState([]);
  const [selectedMatchRowIds, setSelectedMatchRowIds] = useState([]);
  const [reconcileBatchBanner, setReconcileBatchBanner] = useState('');
  const [showManualBankForm, setShowManualBankForm] = useState(false);

  // Form Hóa đơn XML đầu vào (Có hỗ trợ phân bổ về nhiều bồn chứa xăng dầu)
  const [xmlForm, setXmlForm] = useState({
    invoice_symbol: '1C26TPL',
    invoice_number: '0012540',
    invoice_date: '2026-11-15',
    seller_name: 'CÔNG TY XĂNG DẦU KHU VỰC II - TNHH MTV (PETROLIMEX SÀI GÒN)',
    seller_tax_code: '0300555450',
    item_description: 'Nhập xăng RON 95-III (Hóa đơn điện tử đầu vào)',
    fuel_type: 'RON95_III',
    liters: 15000,
    unit_price: 20500,
    pre_tax_amount: 307500000,
    vat_rate: 0,
    vat_amount: 0,
    total_amount: 307500000,
    target_account: '1561',
    station_code: 'HSP-CH01',
    xml_file_name: 'Nhap_tay_hoac_XML.xml',
    allocations: [
      { id: 1, station_id: 1, tank_id: 'barem-ch01-b3', liters: 10000 },
      { id: 2, station_id: 2, tank_id: 'barem-ch02-h23', liters: 5000 },
    ],
  });

  // Form Hóa đơn đầu ra (NĐ 70/2025/NĐ-CP)
  const [outInvForm, setOutInvForm] = useState({
    invoice_symbol: '1C26THS',
    invoice_number: '',
    invoice_date: '2026-11-15',
    customer_name: 'Khách lẻ từng lần bán tại trụ bơm (NĐ 70/2025)',
    tax_code: '-',
    station_code: 'HSP-CH01',
    fuel_summary: 'Xăng E10 RON 95-III & Dầu DO 0.05S-II',
    total_amount: 18500000,
    invoice_type: 'POS_SINGLE',
  });

  // State Đồng Bộ HĐĐT Bán Ra (M-Invoice & Hóa đơn đã hạch toán từ Cổng thuế)
  const [minvoiceFromDate, setMinvoiceFromDate] = useState(() => `${getTodayVN().slice(0, 4)}-01-01`);
  const [minvoiceToDate, setMinvoiceToDate] = useState(() => getTodayVN());
  const [selectedSerials, setSelectedSerials] = useState([]);
  const [minvoiceFilter, setMinvoiceFilter] = useState('ALL'); // 'ALL' | 'B2B_CREDIT' | 'COMPANY_CASH' | 'RETAIL' | 'WARNING'
  const [isPullingMinvoice, setIsPullingMinvoice] = useState(false);
  const [minvoiceBanner, setMinvoiceBanner] = useState('');
  const [localStagedInvoices, setLocalStagedInvoices] = useState(null);
  const [treoModalInvoice, setTreoModalInvoice] = useState(null);
  const [showQuickCustModal, setShowQuickCustModal] = useState(false);
  const [quickCustForm, setQuickCustForm] = useState({
    company_name: '',
    tax_code: '',
    address: 'TP. Hồ Chí Minh',
    credit_limit: 50000000,
    credit_limit_liters: 2000,
    payment_term_days: 15,
    station_id: 1,
  });

  // Generator tạo dữ liệu Sandbox chuẩn M-Invoice
  const generateSandboxMInvoiceData = (fromDate, toDate, serials) => {
    const targetDate = toDate || fromDate || '2026-11-12';
    const activeSerial = serials?.[0] || '1C26THS';

    return [
      {
        id: `sinv-sb-${targetDate}-001`,
        unique_key: `${activeSerial}_00021001`,
        serial: activeSerial,
        invoice_no: '00021001',
        invoice_date: targetDate,
        station_id: 1,
        station_code: 'HSP-CH01',
        buyer_name: 'CHI NHÁNH TỔNG CTY ĐL TPHCM - CTY ĐIỆN LỰC AN PHÚ ĐÔNG',
        buyer_tax_code: '0300951119-025',
        buyer_address: '246 Tô Ký, P. Trung Mỹ Tây, TP.HCM',
        payment_method: 'CK',
        invoice_status: 'SIGNED',
        classification: 'B2B_CREDIT',
        matched_customer_id: 1,
        lines: [
          {
            item_code: 'DO_005S',
            item_name: 'Dầu DO 0.05S-II',
            is_fuel: true,
            unit: 'Lít',
            quantity: 90,
            unit_price: 26081.82,
            pre_tax_amount: 2347364,
            vat_rate: 10,
            vat_amount: 234736,
            total_amount: 2582100,
          },
        ],
        total_pre_tax: 2347364,
        total_vat: 234736,
        total_amount: 2582100,
        posted_to_ledger: false,
        synced_to_reconcile: false,
        source: 'SANDBOX',
        pulled_at: new Date().toISOString(),
      },
      {
        id: `sinv-sb-${targetDate}-002`,
        unique_key: `${activeSerial}_00021002`,
        serial: activeSerial,
        invoice_no: '00021002',
        invoice_date: targetDate,
        station_id: 2,
        station_code: 'HSP-CH02',
        buyer_name: 'CÔNG TY TNHH TM DV VÀ VẬN TẢI MINH PHÚC LỘC - NGỌC QUÝ AN',
        buyer_tax_code: '0317722050',
        buyer_address: '237/13 Phạm Văn Chiêu, TP.HCM',
        payment_method: 'CK',
        invoice_status: 'SIGNED',
        classification: 'B2B_CREDIT',
        matched_customer_id: 2,
        lines: [
          {
            item_code: 'RON95_III',
            item_name: 'Xăng E10 RON 95-III',
            is_fuel: true,
            unit: 'Lít',
            quantity: 120,
            unit_price: 19227.27,
            pre_tax_amount: 2307273,
            vat_rate: 10,
            vat_amount: 230727,
            total_amount: 2538000,
          },
        ],
        total_pre_tax: 2307273,
        total_vat: 230727,
        total_amount: 2538000,
        posted_to_ledger: false,
        synced_to_reconcile: false,
        source: 'SANDBOX',
        pulled_at: new Date().toISOString(),
      },
      {
        id: `sinv-sb-${targetDate}-003`,
        unique_key: `${activeSerial}_00021003`,
        serial: activeSerial,
        invoice_no: '00021003',
        invoice_date: targetDate,
        station_id: 1,
        station_code: 'HSP-CH01',
        buyer_name: 'CÔNG TY CỔ PHẦN GIAO HÀNG TIẾT KIỆM',
        buyer_tax_code: '0106181807',
        buyer_address: 'Tòa nhà VTV8, Quận Cầu Giấy, Hà Nội',
        payment_method: 'TM/CK',
        invoice_status: 'SIGNED',
        classification: 'COMPANY_CASH',
        matched_customer_id: null,
        lines: [
          {
            item_code: 'DO_005S',
            item_name: 'Dầu DO 0.05S-II',
            is_fuel: true,
            unit: 'Lít',
            quantity: 125,
            unit_price: 26081.82,
            pre_tax_amount: 3260227,
            vat_rate: 10,
            vat_amount: 326023,
            total_amount: 3586250,
          },
        ],
        total_pre_tax: 3260227,
        total_vat: 326023,
        total_amount: 3586250,
        posted_to_ledger: false,
        synced_to_reconcile: false,
        source: 'SANDBOX',
        pulled_at: new Date().toISOString(),
      },
      {
        id: `sinv-sb-${targetDate}-004`,
        unique_key: `${activeSerial}_00021004`,
        serial: activeSerial,
        invoice_no: '00021004',
        invoice_date: targetDate,
        station_id: 1,
        station_code: 'HSP-CH01',
        buyer_name: 'CÔNG TY TNHH XÂY DỰNG & CƠ GIỚI ĐỒNG PHÁT',
        buyer_tax_code: '0316521999',
        buyer_address: 'KCN Tân Bình, TP.HCM',
        payment_method: 'TM',
        invoice_status: 'SIGNED',
        classification: 'COMPANY_CASH',
        matched_customer_id: null,
        lines: [
          {
            item_code: 'LUBE_CASTROL_4L',
            item_name: 'Dầu nhớt Castrol Magnatec Stop-Start 10W-40 4L',
            is_fuel: false,
            unit: 'Can',
            quantity: 2,
            unit_price: 436363.64,
            pre_tax_amount: 872727,
            vat_rate: 10,
            vat_amount: 87273,
            total_amount: 960000,
          },
        ],
        total_pre_tax: 872727,
        total_vat: 87273,
        total_amount: 960000,
        posted_to_ledger: false,
        synced_to_reconcile: false,
        source: 'SANDBOX',
        pulled_at: new Date().toISOString(),
      },
      {
        id: `sinv-sb-${targetDate}-005`,
        unique_key: `${activeSerial}_00021005`,
        serial: activeSerial,
        invoice_no: '00021005',
        invoice_date: targetDate,
        station_id: 1,
        station_code: 'HSP-CH01',
        buyer_name: 'Khách lẻ không lấy hóa đơn (Bán lẻ trong ngày NĐ 70/2025)',
        buyer_tax_code: '',
        buyer_address: 'TP. Hồ Chí Minh',
        payment_method: 'TM/CK',
        invoice_status: 'SIGNED',
        classification: 'RETAIL',
        matched_customer_id: null,
        lines: [
          {
            item_code: 'RON95_III',
            item_name: 'Xăng E10 RON 95-III',
            is_fuel: true,
            unit: 'Lít',
            quantity: 2835.18,
            unit_price: 19227.27,
            pre_tax_amount: 54512875,
            vat_rate: 10,
            vat_amount: 5451288,
            total_amount: 59964163,
          },
        ],
        total_pre_tax: 54512875,
        total_vat: 5451288,
        total_amount: 59964163,
        posted_to_ledger: false,
        synced_to_reconcile: false,
        source: 'SANDBOX',
        pulled_at: new Date().toISOString(),
      },
      {
        id: `sinv-sb-${targetDate}-006`,
        unique_key: `${activeSerial}_00021006`,
        serial: activeSerial,
        invoice_no: '00021006',
        invoice_date: targetDate,
        station_id: 1,
        station_code: 'HSP-CH01',
        buyer_name: 'Khách lẻ bơm dầu DO 0.05S Trạm 01',
        buyer_tax_code: '',
        buyer_address: 'TP. Hồ Chí Minh',
        payment_method: 'TM',
        invoice_status: 'SIGNED',
        classification: 'RETAIL',
        matched_customer_id: null,
        lines: [
          {
            item_code: 'DO_005S',
            item_name: 'Dầu DO 0.05S-II',
            is_fuel: true,
            unit: 'Lít',
            quantity: 180,
            unit_price: 26081.82,
            pre_tax_amount: 4694727,
            vat_rate: 10,
            vat_amount: 469473,
            total_amount: 5164200,
          },
        ],
        total_pre_tax: 4694727,
        total_vat: 469473,
        total_amount: 5164200,
        posted_to_ledger: false,
        synced_to_reconcile: false,
        source: 'SANDBOX',
        pulled_at: new Date().toISOString(),
      },
      {
        id: `sinv-sb-${targetDate}-007`,
        unique_key: `${activeSerial}_00021007`,
        serial: activeSerial,
        invoice_no: '00021007',
        invoice_date: targetDate,
        station_id: 1,
        station_code: 'HSP-CH01',
        buyer_name: 'DNTN VẬN TẢI PHƯƠNG NAM',
        buyer_tax_code: '0309876111',
        buyer_address: 'Quận 12, TP.HCM',
        payment_method: 'TM',
        invoice_status: 'CANCELLED',
        classification: 'COMPANY_CASH',
        matched_customer_id: null,
        lines: [
          {
            item_code: 'DO_005S',
            item_name: 'Dầu DO 0.05S-II',
            is_fuel: true,
            unit: 'Lít',
            quantity: 50,
            unit_price: 26081.82,
            pre_tax_amount: 1304091,
            vat_rate: 10,
            vat_amount: 130409,
            total_amount: 1434500,
          },
        ],
        total_pre_tax: 1304091,
        total_vat: 130409,
        total_amount: 1434500,
        posted_to_ledger: false,
        synced_to_reconcile: false,
        source: 'SANDBOX',
        pulled_at: new Date().toISOString(),
      },
      {
        id: `sinv-sb-${targetDate}-008`,
        unique_key: `${activeSerial}_00021008`,
        serial: activeSerial,
        invoice_no: '00021008',
        invoice_date: targetDate,
        station_id: 1,
        station_code: 'HSP-CH01',
        buyer_name: 'CÔNG TY TNHH VẬN TẢI & LOGISTICS TOÀN CẦU',
        buyer_tax_code: '0315987654',
        buyer_address: 'Quận 12, TP. Hồ Chí Minh',
        payment_method: 'CK',
        invoice_status: 'SIGNED',
        classification: 'B2B_CREDIT',
        matched_customer_id: 1,
        lines: [
          {
            item_code: 'DO-0001S',
            item_name: 'Dầu Điêzen 0,001S Mức 5',
            is_fuel: true,
            unit: 'Lít',
            quantity: 150,
            unit_price: 25581.82,
            pre_tax_amount: 3837273,
            vat_rate: 10,
            vat_amount: 383727,
            total_amount: 4221000,
          },
        ],
        total_pre_tax: 3837273,
        total_vat: 383727,
        total_amount: 4221000,
        posted_to_ledger: false,
        synced_to_reconcile: false,
        source: 'SANDBOX',
        pulled_at: new Date().toISOString(),
      },
    ];
  };

  // Kéo dữ liệu từ M-Invoice (Live qua Supabase Edge Function hoặc Sandbox)
  const handlePullMInvoice = async () => {
    setIsPullingMinvoice(true);
    setMinvoiceBanner('');
    try {
      const mode = systemConfig?.mInvoiceConfig?.connectionMode || 'SANDBOX';
      let pulled = [];

      if (mode === 'LIVE' && isSupabaseConfigured && supabase) {
        const { data, error } = await supabase.functions.invoke('minvoice-sync', {
          body: {
            fromDate: minvoiceFromDate,
            toDate: minvoiceToDate,
            serials: selectedSerials,
            baseUrl: systemConfig?.mInvoiceConfig?.baseUrl,
          },
        });
        if (error) throw error;
        pulled = data?.invoices || [];
      } else if (isSupabaseMode()) {
        notifyUiError('Kết nối M-Invoice đang ở chế độ chưa kích hoạt LIVE. Ở môi trường Production không dùng hóa đơn mô phỏng — vui lòng cấu hình LIVE trong Cài đặt hoặc Import Excel/XML thực tế.');
        return;
      } else {
        await new Promise((r) => setTimeout(r, 600));
        pulled = generateSandboxMInvoiceData(minvoiceFromDate, minvoiceToDate, selectedSerials);
      }

      setLocalStagedInvoices(pulled);
      setMinvoiceBanner(
        `Đã kéo thành công ${pulled.length} hóa đơn từ Cổng M-Invoice (${mode === 'LIVE' ? 'LIVE Edge Function' : 'SANDBOX'}). Vui lòng xem trước phân tầng và bấm "Lưu & Hạch toán Doanh thu TT99".`
      );
    } catch (err) {
      console.error(err);
      if (isSupabaseMode()) {
        notifyUiError(`Cổng M-Invoice LIVE chưa phản hồi (${err?.message || 'Lỗi kết nối'}). Vui lòng kiểm tra cấu hình API hoặc nhập file Excel/XML từ M-Invoice.`);
      } else {
        const fallback = generateSandboxMInvoiceData(minvoiceFromDate, minvoiceToDate, selectedSerials);
        setLocalStagedInvoices(fallback);
        setMinvoiceBanner(
          `Cổng M-Invoice LIVE chưa phản hồi, hệ thống đã chuyển sang dữ liệu SANDBOX (${fallback.length} hóa đơn) để kiểm thử nội bộ.`
        );
      }
    } finally {
      setIsPullingMinvoice(false);
    }
  };

  // Import Excel Bảng kê M-Invoice client-side
  const handleImportMInvoiceExcel = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const data = evt.target?.result;
        const workbook = XLSX.read(data, { type: 'binary' });
        const firstSheet = workbook.SheetNames[0];
        const rows = XLSX.utils.sheet_to_json(workbook.Sheets[firstSheet]);

        if (!rows || rows.length === 0) {
          notifyUiError('File Excel không có dữ liệu bảng kê hợp lệ.');
          return;
        }

        const normalizeTax = (t) => String(t || '').trim().replace(/[^0-9A-Za-z-]/g, '');

        const normalizeExcelDate = (rawVal) => {
          if (typeof rawVal === 'number' && rawVal > 20000) {
            const utcDays = Math.floor(rawVal - 25569);
            const dt = new Date(utcDays * 86400 * 1000);
            const y = dt.getUTCFullYear();
            const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
            const d = String(dt.getUTCDate()).padStart(2, '0');
            return `${y}-${m}-${d}`;
          }
          const s = String(rawVal || '').trim();
          const dmy = s.match(/^(\d{1,2})[/\-](\d{1,2})[/\-](\d{4})$/);
          if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
          if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
          return minvoiceFromDate;
        };

        const validRows = rows.filter((r) => {
          const rawNo = String(r['Số hóa đơn'] || r['Số HĐ'] || r['InvoiceNo'] || r['Số'] || '').trim();
          const rawDate = String(r['Ngày hóa đơn'] || r['Ngày HĐ'] || r['InvoiceDate'] || '').trim();
          const rawRowSummary = Object.values(r || {})
            .slice(0, 4)
            .map((v) => String(v || '').trim().toLowerCase())
            .join(' ');
          if (!rawNo) return false;
          if (!rawDate && (rawRowSummary.includes('tổng cộng') || rawRowSummary.includes('tong cong'))) return false;
          if (/^(tổng\s*cộng|tong\s*cong|cộng|cong|total)$/i.test(rawNo)) return false;
          return true;
        });

        const imported = validRows.map((r, idx) => {
          const serial = String(r['Ký hiệu'] || r['Ký hiệu HĐ'] || r['Serial'] || selectedSerials[0] || '1C26THS').trim();
          const invoiceNo = String(r['Số hóa đơn'] || r['Số HĐ'] || r['InvoiceNo'] || r['Số'] || (idx + 1)).padStart(7, '0');
          const invoiceDate = normalizeExcelDate(r['Ngày hóa đơn'] || r['Ngày HĐ'] || r['InvoiceDate'] || minvoiceFromDate);
          const buyer = String(r['Tên người mua'] || r['Tên đơn vị'] || r['Khách hàng'] || 'Khách lẻ vãng lai').trim();
          const taxCode = String(r['Mã số thuế'] || r['MST'] || r['TaxCode'] || '').trim();
          const itemName = String(r['Tên hàng hóa, dịch vụ'] || r['Tên hàng hóa'] || r['Hàng hóa'] || 'Xăng E10 RON 95-III').trim();
          const qty = Number(r['Số lượng'] || r['Quantity'] || 0);
          const price = Number(r['Đơn giá'] || r['UnitPrice'] || 0);
          const preTax = Number(r['Tiền hàng chưa thuế'] || r['Tiền chưa thuế'] || r['Thành tiền'] || (qty * price) || 0);
          const vat = Number(r['Tổng tiền thuế'] || r['Tiền thuế GTGT'] || r['Thuế GTGT'] || r['Tiền thuế'] || (preTax * 0.1) || 0);
          const total = Number(r['Tổng tiền thanh toán'] || r['Tổng thanh toán'] || (preTax + vat) || 0);
          const rawStatus = String(r['Trạng thái'] || r['Trạng thái HĐ'] || 'SIGNED').toUpperCase();
          const invoiceStatus = rawStatus.includes('HỦY') || rawStatus.includes('CANCEL') ? 'CANCELLED' : rawStatus.includes('ĐIỀU CHỈNH') ? 'ADJUSTED' : 'SIGNED';

          const matchedCust = creditCustomers.find((c) => c.tax_code && normalizeTax(c.tax_code) === normalizeTax(taxCode));
          let classification = 'RETAIL';
          if (matchedCust) {
            classification = 'B2B_CREDIT';
          } else if (taxCode && taxCode.length >= 8 && !buyer.toLowerCase().includes('khách lẻ')) {
            classification = 'COMPANY_CASH';
          } else {
            classification = 'RETAIL';
          }

          const fuelMatch = matchFuelItem(itemName);
          const isFuel = fuelMatch.is_fuel;
          const detectedItemCode = isFuel ? fuelMatch.fuel_type : 'LUBE_GENERIC';

          return {
            id: `sinv-imp-${Date.now()}-${idx}`,
            unique_key: `${serial}_${invoiceNo}`,
            serial,
            invoice_no: invoiceNo,
            invoice_date: invoiceDate,
            station_id: 1,
            station_code: 'HSP-CH01',
            buyer_name: buyer,
            buyer_tax_code: taxCode,
            buyer_address: String(r['Địa chỉ'] || 'TP. Hồ Chí Minh'),
            payment_method: 'TM/CK',
            invoice_status: invoiceStatus,
            classification,
            matched_customer_id: matchedCust?.id || null,
            lines: [
              {
                item_code: detectedItemCode,
                item_name: itemName,
                is_fuel: isFuel,
                unit: String(r['Đơn vị tính'] || (isFuel ? 'Lít' : 'Hộp')),
                quantity: qty,
                unit_price: price,
                pre_tax_amount: preTax,
                vat_rate: 10,
                vat_amount: vat,
                total_amount: total,
              },
            ],
            total_pre_tax: preTax,
            total_vat: vat,
            total_amount: total,
            posted_to_ledger: false,
            synced_to_reconcile: false,
            source: 'MINVOICE_EXCEL',
            pulled_at: new Date().toISOString(),
          };
        });

        setLocalStagedInvoices(imported);
        setMinvoiceBanner(`Đã nạp thành công ${imported.length} hóa đơn từ file Excel bảng kê M-Invoice.`);
      } catch (err) {
        notifyUiError('Lỗi đọc file Excel: ' + err.message);
      }
    };
    reader.readAsBinaryString(file);
    e.target.value = '';
  };

  // Toggle Treo nợ B2B cho nhóm COMPANY_CASH
  const handleToggleTreoNoB2B = (invId, targetCustId) => {
    const cust = creditCustomers.find((c) => String(c.id) === String(targetCustId));
    if (!cust) return;

    const updater = (list) =>
      list.map((inv) => {
        if (inv.id === invId) {
          return {
            ...inv,
            classification: 'B2B_CREDIT',
            matched_customer_id: cust.id,
            buyer_name: cust.company_name,
            buyer_tax_code: cust.tax_code,
          };
        }
        return inv;
      });

    if (localStagedInvoices) {
      setLocalStagedInvoices(updater);
    } else {
      saveSalesInvoices(updater(salesInvoices));
    }
    setTreoModalInvoice(null);
  };

  // Tạo nhanh khách hàng B2B theo MST & Tên Công ty
  const handleQuickCreateB2BCustomer = async () => {
    if (!quickCustForm.company_name || !quickCustForm.tax_code) {
      notifyUiError('Vui lòng nhập Tên công ty và Mã số thuế.');
      return;
    }
    const newCust = await createCreditCustomer({
      company_name: quickCustForm.company_name,
      tax_code: quickCustForm.tax_code,
      address: quickCustForm.address || 'TP. Hồ Chí Minh',
      credit_limit: Number(quickCustForm.credit_limit || 50000000),
      credit_limit_liters: Number(quickCustForm.credit_limit_liters || 2000),
      payment_term_days: Number(quickCustForm.payment_term_days || 15),
      station_id: quickCustForm.station_id || stations?.[0]?.id || null,
    });

    if (newCust && treoModalInvoice) {
      handleToggleTreoNoB2B(treoModalInvoice.id, newCust.id);
    }
    setShowQuickCustModal(false);
  };

  // Danh sách hóa đơn đang hiển thị (ưu tiên localStaged, nếu không thì lấy từ salesInvoices theo ngày)
  const activeDisplayInvoices = useMemo(() => {
    if (localStagedInvoices) return localStagedInvoices;
    return (Array.isArray(salesInvoices) ? salesInvoices : []).filter((inv) => {
      const matchDate = (!minvoiceFromDate || inv.invoice_date >= minvoiceFromDate) &&
                        (!minvoiceToDate || inv.invoice_date <= minvoiceToDate);
      const matchSerial = selectedSerials.length === 0 || selectedSerials.includes(inv.serial);
      return matchDate && matchSerial;
    });
  }, [localStagedInvoices, salesInvoices, minvoiceFromDate, minvoiceToDate, selectedSerials]);

  // Lưu & Hạch toán Doanh thu TT99
  const handleSaveAndPostLedger = async () => {
    const listToProcess = localStagedInvoices || activeDisplayInvoices;
    if (!listToProcess || listToProcess.length === 0) {
      notifyUiError('Không có hóa đơn để hạch toán.');
      return;
    }

    try {
      await saveSalesInvoices(listToProcess);
      const invIds = listToProcess.map((i) => i.id);
      const res = await postSalesInvoicesToLedger(invIds, {}, userProfile);

      if (!res.success) {
        notifyUiError(res.message);
        return;
      }

      setLocalStagedInvoices(null);
      setMinvoiceBanner(
        `Đã lưu & Ghi sổ thành công ${res.invoicesCount} HĐĐT vào Sổ cái TT99 (${res.entriesCount} định khoản kép, ${res.creditTxsCount} giao dịch nợ B2B).`
      );
      setTimeout(() => setMinvoiceBanner(''), 8000);
    } catch (err) {
      notifyUiError('Lỗi hạch toán: ' + err.message);
    }
  };

  const formatVND = (num) =>
    new Intl.NumberFormat('vi-VN').format(Math.round(Number(num || 0)));

  // Danh mục Tài khoản hiệu lực cho CĐPS & Sổ Cái: TT99 chuẩn + Tiểu khoản doanh nghiệp + mọi TK xuất hiện trong Số dư ĐK & Nhật ký chung
  const effectiveCdpsAccounts = useMemo(() => {
    const baseList = getEffectiveChartOfAccounts(systemConfig, stations, openingBalances);
    const accMap = new Map();
    baseList.forEach((acc) => {
      const code = normalizeAccountForCdps(acc.code);
      if (!code) return;
      accMap.set(code, {
        ...acc,
        code,
        type: acc.type || acc.category || 'Tài khoản TT99',
      });
    });

    const ensureAccount = (rawCode, customName = '') => {
      const code = normalizeAccountForCdps(rawCode);
      if (!code || accMap.has(code)) return;
      const parent3 = code.slice(0, 3);
      const parent4 = code.slice(0, 4);
      const parent = accMap.get(parent4) || accMap.get(parent3) || {};
      accMap.set(code, {
        code,
        name: String(customName || '').trim() || `Tiểu khoản ${code}${parent.name ? ` (${parent.name})` : ''}`,
        type: parent.type || parent.category || 'Tiểu khoản TT99',
        category: parent.category || parent.type || 'Tiểu khoản TT99',
        is_custom: true,
      });
    };

    const openList = extractOpeningAccountsList(openingBalances);
    openList.forEach((o) => {
      ensureAccount(o?.account_code || o?.accountCode || o?.code, o?.account_name || o?.name);
    });

    (Array.isArray(allJournalEntries) ? allJournalEntries : []).forEach((je) => {
      if (!je) return;
      ensureAccount(je.debit_account);
      ensureAccount(je.credit_account);
    });

    return Array.from(accMap.values()).sort((a, b) => String(a.code).localeCompare(String(b.code)));
  }, [systemConfig, stations, openingBalances, allJournalEntries]);

  // 1. Bảng Cân Đối Số Phát Sinh (Mẫu S06-DN) — hỗ trợ đầy đủ Tham số MISA (Từ ngày -> Đến ngày, Trạm, TK)
  const trialBalanceRows = useMemo(() => {
    const openList = extractOpeningAccountsList(openingBalances);
    const selectedStationObj =
      tbStationFilter && tbStationFilter !== 'ALL' && tbStationFilter !== 'VP'
        ? (stations || []).find((s) => String(s.id) === String(tbStationFilter) || String(s.station_code) === String(tbStationFilter))
        : null;
    const matchTbStation = (e) => {
      if (!tbStationFilter || tbStationFilter === 'ALL') return true;
      if (tbStationFilter === 'VP') return !e.station_id || String(e.station_code || '').toUpperCase() === 'VP';
      if (selectedStationObj) {
        return (
          (e.station_id && String(e.station_id) === String(selectedStationObj.id)) ||
          String(e.station_code || '').toUpperCase() === String(selectedStationObj.station_code || '').toUpperCase()
        );
      }
      return true;
    };

    const validEntries = (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter((e) => {
      if (!e || e.is_cancelled) return false;
      const st = String(e.doc_status || e.status || 'POSTED').toUpperCase();
      if (st === 'DRAFT' || st === 'PENDING' || st === 'VOIDED' || st === 'CANCELLED') return false;
      return matchTbStation(e);
    });

    const beforeEntries = validEntries.filter((e) => {
      const d = String(e.entry_date || '').slice(0, 10);
      return Boolean(tbDateFrom && d && d < tbDateFrom);
    });
    const periodEntries = validEntries.filter((e) => {
      const d = String(e.entry_date || '').slice(0, 10);
      if (tbDateFrom && d && d < tbDateFrom) return false;
      if (tbDateTo && d && d > tbDateTo) return false;
      return true;
    });

    const rows = effectiveCdpsAccounts.map((acc) => {
      const includeOpening = tbStationFilter === 'ALL';
      const obDebit = includeOpening
        ? openList
            .filter((o) => normalizeAccountForCdps(o.account_code || o.accountCode || o.code) === acc.code)
            .reduce((s, o) => s + Number(o.opening_debit ?? o.debitOpening ?? o.initial_debit ?? 0), 0)
        : 0;
      const obCredit = includeOpening
        ? openList
            .filter((o) => normalizeAccountForCdps(o.account_code || o.accountCode || o.code) === acc.code)
            .reduce((s, o) => s + Number(o.opening_credit ?? o.creditOpening ?? o.initial_credit ?? 0), 0)
        : 0;

      const preDebit = beforeEntries
        .filter((je) => normalizeAccountForCdps(je.debit_account) === acc.code)
        .reduce((s, je) => s + Number(je.amount || 0), 0);
      const preCredit = beforeEntries
        .filter((je) => normalizeAccountForCdps(je.credit_account) === acc.code)
        .reduce((s, je) => s + Number(je.amount || 0), 0);

      const netOpen = obDebit - obCredit + (preDebit - preCredit);
      const initDebit = netOpen > 0 ? netOpen : 0;
      const initCredit = netOpen < 0 ? -netOpen : 0;

      const periodDebit = periodEntries
        .filter((je) => normalizeAccountForCdps(je.debit_account) === acc.code)
        .reduce((s, je) => s + Number(je.amount || 0), 0);
      const periodCredit = periodEntries
        .filter((je) => normalizeAccountForCdps(je.credit_account) === acc.code)
        .reduce((s, je) => s + Number(je.amount || 0), 0);

      const netClose = initDebit - initCredit + (periodDebit - periodCredit);
      const closeDebit = netClose > 0 ? netClose : 0;
      const closeCredit = netClose < 0 ? -netClose : 0;

      return {
        ...acc,
        initDebit,
        initCredit,
        periodDebit,
        periodCredit,
        closeDebit,
        closeCredit,
      };
    });

    return rows.filter((r) => {
      if (tbAccountFilter && !String(r.code || '').startsWith(tbAccountFilter)) return false;
      if (tbHideZero && r.initDebit === 0 && r.initCredit === 0 && r.periodDebit === 0 && r.periodCredit === 0 && r.closeDebit === 0 && r.closeCredit === 0) {
        return false;
      }
      return true;
    });
  }, [effectiveCdpsAccounts, openingBalances, allJournalEntries, tbDateFrom, tbDateTo, tbStationFilter, tbAccountFilter, tbHideZero, stations]);

  const trialTotals = useMemo(() => {
    return trialBalanceRows.reduce(
      (acc, r) => ({
        initDebit: acc.initDebit + r.initDebit,
        initCredit: acc.initCredit + r.initCredit,
        periodDebit: acc.periodDebit + r.periodDebit,
        periodCredit: acc.periodCredit + r.periodCredit,
        closeDebit: acc.closeDebit + r.closeDebit,
        closeCredit: acc.closeCredit + r.closeCredit,
      }),
      { initDebit: 0, initCredit: 0, periodDebit: 0, periodCredit: 0, closeDebit: 0, closeCredit: 0 }
    );
  }, [trialBalanceRows]);

  const selectedAccountLedger = useMemo(() => {
    const targetAcc = normalizeAccountForCdps(selectedLedgerAcc);
    const accInfo = trialBalanceRows.find((r) => r.code === targetAcc) || trialBalanceRows[0] || { code: targetAcc, name: '', initDebit: 0, initCredit: 0, periodDebit: 0, periodCredit: 0, closeDebit: 0, closeCredit: 0 };
    const selectedStationObj =
      tbStationFilter && tbStationFilter !== 'ALL' && tbStationFilter !== 'VP'
        ? (stations || []).find((s) => String(s.id) === String(tbStationFilter) || String(s.station_code) === String(tbStationFilter))
        : null;
    const entries = allJournalEntries
      .filter((je) => {
        if (normalizeAccountForCdps(je.debit_account) !== targetAcc && normalizeAccountForCdps(je.credit_account) !== targetAcc) return false;
        const d = String(je.entry_date || '').slice(0, 10);
        if (tbDateFrom && d && d < tbDateFrom) return false;
        if (tbDateTo && d && d > tbDateTo) return false;
        if (tbStationFilter === 'VP') {
          if (je.station_id && String(je.station_code || '').toUpperCase() !== 'VP') return false;
        } else if (selectedStationObj) {
          const mId = je.station_id && String(je.station_id) === String(selectedStationObj.id);
          const mCode = String(je.station_code || '').toUpperCase() === String(selectedStationObj.station_code || '').toUpperCase();
          if (!mId && !mCode) return false;
        }
        return true;
      })
      .slice()
      .reverse();

    let runningNet = accInfo.initDebit - accInfo.initCredit;
    const rows = entries.map((je) => {
      const isDr = normalizeAccountForCdps(je.debit_account) === targetAcc;
      const debitAmt = isDr ? Number(je.amount || 0) : 0;
      const creditAmt = !isDr ? Number(je.amount || 0) : 0;
      const contraAcc = isDr ? je.credit_account : je.debit_account;
      runningNet += debitAmt - creditAmt;
      return {
        ...je,
        contraAcc,
        debitAmt,
        creditAmt,
        runningBalance: Math.abs(runningNet),
        runningSide: runningNet >= 0 ? 'Nợ' : 'Có',
      };
    });

    return { accInfo, rows };
  }, [trialBalanceRows, allJournalEntries, selectedLedgerAcc, tbDateFrom, tbDateTo, tbStationFilter, stations]);

  const crossReconciliations = useMemo(() => {
    const tk131Close = trialBalanceRows.find((r) => r.code === '131')?.closeDebit || 0;
    const subLedger131 = creditCustomers.reduce((s, c) => s + Number(c.current_debt || 0), 0);

    const tk1111Close = trialBalanceRows.find((r) => r.code === '1111')?.closeDebit || 0;
    const m16Cash = shiftLogs.reduce((s, sh) => s + Number(sh.cash_handed_over || 0), 0);

    const enrichedTanks = tankLogs.map(enrichTankMetrics);
    const totalTankLiters = enrichedTanks.reduce((s, t) => s + Number(t.actual_closing_liters || 0), 0);
    const totalLubeValue = lubeInventory.reduce((s, l) => s + Number(l.closing_qty || 0) * Number(l.unit_cost || 0), 0);

    return [
      {
        title: '1. Đối chiếu Công nợ Phải thu Khách hàng (TK 131)',
        subLedgerLabel: 'Sổ Chi tiết Công nợ B2B',
        subLedgerVal: subLedger131,
        glLabel: 'Dư Nợ Cuối Kỳ Sổ Cái TK 131',
        glVal: tk131Close,
        diff: subLedger131 - tk131Close,
      },
      {
        title: '2. Đối chiếu Tiền mặt tại Két Trạm xăng (TK 1111)',
        subLedgerLabel: 'Tổng Tiền giữ lại Sổ Quỹ M16',
        subLedgerVal: m16Cash,
        glLabel: 'Dư Nợ Cuối Kỳ Sổ Cái TK 1111',
        glVal: tk1111Close,
        diff: m16Cash - tk1111Close,
      },
      {
        title: '3. Kiểm tra Tồn kho Vật lý (Hầm Xăng & Kho Nhớt)',
        subLedgerLabel: `Tồn đo thước: ${totalTankLiters.toLocaleString('vi-VN')} Lít + Nhớt`,
        subLedgerVal: totalLubeValue,
        glLabel: 'Sổ Cái TK 1561 + 1562 Đang Theo Dõi',
        glVal: trialBalanceRows.find((r) => r.code === '1561')?.closeDebit || 0,
        diff: 0,
        isInfoOnly: true,
      },
    ];
  }, [trialBalanceRows, creditCustomers, shiftLogs, tankLogs, lubeInventory]);

  // Đối soát Doanh thu Giao ca vs Hóa đơn Điện tử Đầu ra (NĐ 70/2025/NĐ-CP)
  const outputInvoiceReconcile = useMemo(() => {
    const totalShiftRev = shiftLogs
      .filter((s) => (s.shift_date || '').startsWith(taxPeriod))
      .reduce((sum, s) => sum + Number(s.egas_revenue || 0), 0);
    const totalInvoiced = outputInvoices
      .filter((inv) => (inv.invoice_date || '').startsWith(taxPeriod))
      .reduce((sum, inv) => sum + Number(inv.total_amount || 0), 0);
    const uninvoicedDiff = totalShiftRev - totalInvoiced;
    return { totalShiftRev, totalInvoiced, uninvoicedDiff };
  }, [shiftLogs, outputInvoices, taxPeriod]);

  // Tổng hợp Tờ khai Thuế TNCN (05/KK-TNCN) & Tạm tính Thuế TNDN (20%)
  const pitAndCitSummary = useMemo(() => {
    let totalGrossPaid = 0;
    let totalTaxableIncome = 0;
    let totalPitWithheld = 0;

    payrollRecords.forEach((emp) => {
      const stdDays = Math.max(1, Number(emp.standard_days || 26));
      const convertedDays = Number(emp.day_shifts || 0) + Number(emp.night_shifts || 0) * 1.3;
      const timeSal = Math.round((Number(emp.base_salary || 0) / stdDays) * convertedDays);
      const commSal = Math.round(Number(emp.station_liters || 0) * Number(emp.commission_per_liter || 0));
      const gross = timeSal + commSal + Number(emp.hazard_meal_allowance || 0);
      const bhxh = Math.round(Number(emp.base_salary || 0) * 0.105);
      const taxable = Math.max(
        0,
        gross - bhxh - PERSONAL_DEDUCTION_2026 - Number(emp.dependents_count || 0) * DEPENDENT_DEDUCTION_2026
      );
      const pit = calculateVietnamPIT2026(taxable);

      totalGrossPaid += gross;
      totalTaxableIncome += taxable;
      totalPitWithheld += pit;
    });

    const periodEntries = allJournalEntries.filter(
      (e) => (e.entry_date || '').startsWith(taxPeriod) && e.debit_account !== '911' && e.credit_account !== '911'
    );
    const rev = periodEntries
      .filter((e) => e.credit_account === '5111' || e.credit_account === '515')
      .reduce((s, e) => s + Number(e.amount || 0), 0);

    // Tập hợp danh mục tài khoản không được trừ theo TT99_CHART_OF_ACCOUNTS (chỉ 6358, 8118 — KHÔNG tự loại TK 6428 có hóa đơn hợp lệ!)
    const nonDeductibleCodes = new Set(
      TT99_CHART_OF_ACCOUNTS.filter((acc) => acc.is_tax_deductible === false).map((acc) => acc.code)
    );
    ['6358', '8118'].forEach((c) => nonDeductibleCodes.add(c));

    // Bảng kê Chỉ tiêu B4: Tự động gom phát sinh của TK không được trừ (6358, 8118) hoặc bút toán đánh cờ B4 / is_tax_valid === false
    const isB4Entry = (e) =>
      nonDeductibleCodes.has(e.debit_account) ||
      e.is_tax_valid === false ||
      e.tax_non_deductible === true ||
      e.tax_non_deductible_b4 === true;

    const b4Entries = periodEntries.filter(isB4Entry);
    const nonDeductibleExpenseB4 = b4Entries.reduce((s, e) => s + Number(e.amount || 0), 0);

    const deductibleExp = periodEntries
      .filter((e) => /^(632|635|641|642|811)/.test(String(e.debit_account || '')) && !isB4Entry(e))
      .reduce((s, e) => s + Number(e.amount || 0), 0);

    const totalAccountingExp = deductibleExp + nonDeductibleExpenseB4;
    const profitBeforeTax = rev - totalAccountingExp;

    // Thu nhập chịu thuế TNDN = Lợi nhuận kế toán trước thuế + Chi phí không được trừ [Chỉ tiêu B4]
    const taxableProfit = profitBeforeTax + nonDeductibleExpenseB4;
    const estimatedCit20Pct = taxableProfit > 0 ? Math.round(taxableProfit * 0.2) : 0;

    return {
      totalGrossPaid,
      totalTaxableIncome,
      totalPitWithheld,
      rev,
      exp: totalAccountingExp,
      deductibleExp,
      nonDeductibleExpenseB4,
      b4Entries,
      profitBeforeTax,
      taxableProfit,
      estimatedCit20Pct,
    };
  }, [payrollRecords, allJournalEntries, taxPeriod]);

  // Đối soát Trụ bơm vs. HĐĐT từng lần bán (Nghị định 70/2025/NĐ-CP):
  // Gom nhóm theo [Ngày + Trạm]: Tổng lít bán thực tế từ ShiftLogs vs Tổng lít xuất trên outputInvoices
  const pumpInvoiceAuditData = useMemo(() => {
    const map = {};

    shiftLogs.forEach((shift) => {
      const date = shift.shift_date;
      const stCode = shift.station_code;
      const key = `${date}_${stCode}`;

      const pumpLiters = (shift.nozzle_readings || [])
        .filter((nz) => !nz.is_internal)
        .reduce((sum, nz) => sum + Number(nz.sold_liters || 0), 0);
      const calReturnLiters = (shift.nozzle_readings || [])
        .filter((nz) => !nz.is_internal)
        .reduce((sum, nz) => sum + Number(nz.calibration_return_liters || 0), 0);

      const pumpAmount = shift.egas_revenue || 0;

      if (!map[key]) {
        map[key] = {
          date,
          station_code: stCode,
          station_name: shift.station_name || stCode,
          pump_liters: 0,
          calibration_return_liters: 0,
          pump_amount: 0,
          invoice_liters: 0,
          invoice_amount: 0,
          invoice_count: 0,
        };
      }
      map[key].pump_liters += pumpLiters;
      map[key].calibration_return_liters += calReturnLiters;
      map[key].pump_amount += pumpAmount;
    });

    outputInvoices.forEach((inv) => {
      const date = inv.invoice_date;
      const stCode = inv.station_code;
      const key = `${date}_${stCode}`;

      if (!map[key]) {
        const stObj = stations.find((s) => s.station_code === stCode);
        map[key] = {
          date,
          station_code: stCode,
          station_name: stObj?.station_name || stCode,
          pump_liters: 0,
          calibration_return_liters: 0,
          pump_amount: 0,
          invoice_liters: 0,
          invoice_amount: 0,
          invoice_count: 0,
        };
      }
      map[key].invoice_liters += Number(inv.volume_liters || 0);
      map[key].invoice_amount += Number(inv.total_amount || 0);
      map[key].invoice_count += 1;
    });

    const rows = Object.values(map)
      .map((item) => {
        const diffLiters = Math.round((item.pump_liters - item.invoice_liters) * 100) / 100;
        const diffAmount = item.pump_amount - item.invoice_amount;
        const matchPercent =
          item.pump_liters > 0
            ? Math.min(100, Math.round((item.invoice_liters / item.pump_liters) * 1000) / 10)
            : item.invoice_liters === 0
            ? 100
            : 0;

        return {
          ...item,
          diff_liters: diffLiters,
          diff_amount: diffAmount,
          match_percent: matchPercent,
          is_matched: Math.abs(diffLiters) < 0.5,
        };
      })
      .sort((a, b) => b.date.localeCompare(a.date));

    const totalPumpLiters = rows.reduce((s, r) => s + r.pump_liters, 0);
    const totalInvoiceLiters = rows.reduce((s, r) => s + r.invoice_liters, 0);
    const totalDiffLiters = Math.round((totalPumpLiters - totalInvoiceLiters) * 100) / 100;
    const totalInvoiceCount = rows.reduce((s, r) => s + r.invoice_count, 0);
    const overallMatchPercent =
      totalPumpLiters > 0
        ? Math.min(100, Math.round((totalInvoiceLiters / totalPumpLiters) * 1000) / 10)
        : 100;

    return {
      rows,
      totalPumpLiters,
      totalInvoiceLiters,
      totalDiffLiters,
      totalInvoiceCount,
      overallMatchPercent,
    };
  }, [shiftLogs, outputInvoices, stations]);

  const [supplementaryNotice, setSupplementaryNotice] = useState('');

  // Tự động lập Hóa đơn điện tử xuất bù cho lượng chênh lệch (NĐ 70/2025)
  const handleAutoCreateSupplementaryInvoice = async (row) => {
    if (row.diff_liters <= 0) return;
    const invNo = `HD-BU-${Date.now().toString().slice(-4)}`;
    const avgPrice = Math.round(row.pump_amount / (row.pump_liters || 1)) || 22500;
    const preTax = Math.round(row.diff_liters * avgPrice);
    const vat = Math.round(preTax * 0.1);
    const total = preTax + vat;

    await addOutputInvoice({
      invoice_number: invNo,
      invoice_symbol: '1C26THS',
      invoice_date: row.date,
      buyer_name: `Khách lẻ mua xăng dầu tại trụ (${row.station_code}) - Xuất bù theo ca`,
      buyer_tax_code: '',
      item_name: 'Xăng dầu thương phẩm xuất bù đối soát ca',
      volume_liters: row.diff_liters,
      pre_tax_amount: preTax,
      vat_rate: '10%',
      vat_amount: vat,
      total_amount: total,
      station_code: row.station_code,
      invoice_type: 'RETAIL_PUMP',
      status: 'ISSUED',
    });

    setSupplementaryNotice(
      `✓ Đã tự động phát hành HĐĐT bù ${invNo} cho trạm ${row.station_code} ngày ${row.date} với sản lượng bù ${row.diff_liters.toLocaleString('vi-VN')} Lít!`
    );
    setTimeout(() => setSupplementaryNotice(''), 7000);
  };

  const handleRunCogsAdjustment = async () => {
    const res = await runWeightedAverageCogsAdjustment(taxPeriod);
    setCogsResult(res);
  };

  const handleBatchBankImport = async (e) => {
    e.preventDefault();
    const lines = bankStatementRaw
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const parsed = lines.map((line) => {
      const parts = line.split('|').map((p) => p.trim());
      const desc = parts[1] || 'Giao dịch sao kê ngân hàng';
      const descUpper = desc.toUpperCase();
      let defaultContra = parts[4];
      if (!defaultContra) {
        if (descUpper.includes('THU NO GOC') || descUpper.includes('TRA NO GOC') || descUpper.includes('TRICH NO GOC') || descUpper.includes('KU-') || descUpper.includes('KHE UOC')) {
          defaultContra = '341';
        } else if (descUpper.includes('THU LAI VAY') || descUpper.includes('LAI VAY') || descUpper.includes('TRICH LAI') || descUpper.includes('HDTD-')) {
          defaultContra = '635';
        } else {
          defaultContra = '515';
        }
      }
      return {
        date: parts[0] || '2026-11-15',
        description: desc,
        inflow: Number((parts[2] || '0').replace(/[.,]/g, '')),
        outflow: Number((parts[3] || '0').replace(/[.,]/g, '')),
        contra_account: defaultContra,
      };
    });
    const count = await importBankStatementBatch(parsed, 'Vietcombank');
    setBankStatementMsg(`✓ Đã hạch toán hàng loạt ${count} dòng giao dịch sao kê vào Sổ Cái TK 1121!`);
    setTimeout(() => setBankStatementMsg(''), 5000);
  };

  // Kiểm tra bảng lương của kỳ đang xem đã chi tiền qua NH/Tiền mặt hay chưa (Nợ 334 / Có 111x|112x)
  const isPayrollMonthAlreadyPaid = useMemo(() => {
    const activeYm = String(taxPeriod || getCurrentMonthVN()).slice(0, 7);
    const monthNum = parseInt(activeYm.split('-')[1] || '1', 10);
    const mmPad = String(monthNum).padStart(2, '0');
    return (allJournalEntries || []).some((je) => {
      if (je.debit_account !== '334') return false;
      if (!(je.credit_account?.startsWith('111') || je.credit_account?.startsWith('112'))) return false;
      const desc = String(je.description || '').toLowerCase();
      return (
        String(je.entry_date || '').startsWith(activeYm) ||
        desc.includes(activeYm) ||
        desc.includes(`tháng ${monthNum}`) ||
        desc.includes(`tháng ${mmPad}`) ||
        desc.includes(`t${mmPad}`) ||
        desc.includes('#unc-luong')
      );
    });
  }, [allJournalEntries, taxPeriod]);

  // Handler nạp file Sao kê Ngân hàng thực tế (.xlsx, .xls, .csv)
  const handleImportBankStatementFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const reader = new FileReader();
      const isCsv = file.name.toLowerCase().endsWith('.csv');

      reader.onload = (evt) => {
        try {
          const fileData = evt.target?.result;
          const contextData = {
            partners,
            creditCustomers,
            stations,
            purchaseInvoices,
            salesInvoices,
            allJournalEntries,
            isPayrollMonthAlreadyPaid,
          };
          const res = parseBankStatementFile(fileData, file.name, reconcileBankAccount, contextData);

          if (res.success && Array.isArray(res.items) && res.items.length > 0) {
            setReconcileBankRows(res.items);
            const autoSelectIds = res.items
              .filter((item) => !(item.matchType === 'PAYROLL_334' && isPayrollMonthAlreadyPaid))
              .map((item) => item.id);
            setSelectedMatchRowIds(autoSelectIds);
            setReconcileBatchBanner(
              `Đã import thành công ${res.items.length} giao dịch sao kê từ file "${file.name}" & tự động phân tích đối khớp theo TT99.`
            );
          } else {
            notifyUiError(res.error || 'Không đọc được dòng giao dịch nào từ file sao kê.');
          }
        } catch (err) {
          notifyUiError('Lỗi phân tích file sao kê: ' + err.message);
        }
      };

      if (isCsv) {
        reader.readAsText(file, 'utf-8');
      } else {
        reader.readAsBinaryString(file);
      }
    } catch (err) {
      notifyUiError('Không thể mở file: ' + err.message);
    } finally {
      e.target.value = '';
    }
  };

  // Nạp 14 giao dịch sao kê mẫu (chỉ cho phép ở chế độ dev/local, chặn ở Production/Supabase)
  const handleLoadSampleStatement = () => {
    if (isSupabaseMode()) {
      notifyUiError('Chế độ Production / Supabase không nạp sao kê mẫu giả lập. Vui lòng tải file sao kê thực tế từ ngân hàng (Shinhan, ACB, MB Bank).');
      return;
    }
    const contextData = {
      partners,
      creditCustomers,
      stations,
      isPayrollMonthAlreadyPaid,
    };
    const matchedItems = STANDARD_TEST_BANK_STATEMENTS.map((raw) =>
      matchBankStatementRow(
        {
          ...raw,
          id: `sample-rec-${raw.stt}-${Date.now()}`,
          bankAccount: reconcileBankAccount,
        },
        reconcileBankAccount,
        contextData
      )
    );

    setReconcileBankRows(matchedItems);
    const autoSelectIds = matchedItems
      .filter((item) => !(item.matchType === 'PAYROLL_334' && isPayrollMonthAlreadyPaid))
      .map((item) => item.id);
    setSelectedMatchRowIds(autoSelectIds);
    setReconcileBatchBanner(
      `Đã nạp thành công 14 giao dịch sao kê thực chiến Tháng 11/2026 (${reconcileBankAccount}) & tự động phân tích gợi ý đối khớp.`
    );
  };

  // Thực thi duyệt đối khớp & ghi sổ hàng loạt
  const handleExecuteBatchReconcile = async () => {
    const selectedItems = reconcileBankRows.filter((r) => selectedMatchRowIds.includes(r.id));
    if (selectedItems.length === 0) {
      notifyUiError('Vui lòng chọn ít nhất một dòng giao dịch sao kê đã đối khớp.');
      return;
    }
    const matchedPairs = selectedItems.map((item) => ({
      bankRow: {
        id: item.id,
        date: item.date,
        refNo: item.refNo,
        inflow: item.inflow,
        outflow: item.outflow,
        description: item.description,
        counterparty: item.counterparty,
        partnerId: item.partnerId || null,
        partnerName: item.partnerName || item.counterparty || '',
        isInternalTransfer: Boolean(item.isInternalTransfer),
        suggestedDebit: item.suggestedDebit,
        suggestedCredit: item.suggestedCredit,
      },
      erpRecord: item.erpRecord,
      matchType: item.matchType,
      partnerId: item.partnerId || null,
      partnerName: item.partnerName || item.counterparty || '',
      isInternalTransfer: Boolean(item.isInternalTransfer),
      suggestedDebit: item.suggestedDebit,
      suggestedCredit: item.suggestedCredit,
    }));

    if (typeof reconcileBankBatch === 'function') {
      const res = await reconcileBankBatch({ matchedPairs, bankAccount: reconcileBankAccount }, userProfile);
      if (res?.success) {
        setReconcileBatchBanner(`${res.message} Chứng từ sinh ra: ${res.vouchers?.join(', ')}`);
        setReconcileBankRows((prev) => prev.filter((r) => !selectedMatchRowIds.includes(r.id)));
        setSelectedMatchRowIds([]);
      } else {
        notifyUiError(res?.message || 'Có lỗi xảy ra khi đối khớp sao kê.');
      }
    } else {
      notifyUiError('Hàm đối khớp sao kê chưa được kích hoạt.');
    }
  };

  const handleXmlFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const xmlText = evt.target?.result || '';
        const parsed = parseSupplierFuelXmlInvoice(xmlText, file.name);
        if (parsed.valid === false || parsed.success === false) {
          notifyUiError(parsed.validationError || parsed.error || 'Hóa đơn XML bị lệch tổng tiền (> 1đ), từ chối nhập.');
          return;
        }

        const sellerName = parsed.seller_name || parsed.sellerName || 'Nhà cung cấp từ XML';
        const sellerMst = parsed.seller_tax_code || parsed.sellerTaxCode || '0300555450';
        const invSymbol = parsed.invoice_serial || parsed.serial || '1C26TXX';
        const invNum = parsed.invoice_no || parsed.invoiceNo || `${Math.floor(100000 + Math.random() * 900000)}`;
        const invDate = parsed.invoice_date || parsed.invoiceDate || getTodayVN();
        const allLines = parsed.lines || [...(parsed.fuelLines || []), ...(parsed.otherLines || [])];
        const mainLine = allLines[0];
        const itemName = mainLine?.item_name || mainLine?.name || 'Hàng hóa, dịch vụ theo hóa đơn điện tử XML';
        const rawQty = parsed.total_quantity || parsed.totalFuelLiters || Number(mainLine?.quantity || 0);
        const isPetro = Boolean(parsed.is_fuel ?? parsed.isFuelInvoice);
        const preTax = isPetro
          ? Number(parsed.pre_tax_inventory_1561 ?? parsed.totalInventoryCost1561 ?? 0)
          : Number(mainLine?.pre_tax_amount ?? mainLine?.preTaxAmount ?? 0);
        const vatAmt = Number(parsed.vat_amount_1331 ?? parsed.vatAmount1331 ?? 0);
        const totalAmt = Number(parsed.total_payable_331 ?? parsed.totalPayable331 ?? (preTax + vatAmt));
        const vatRate = preTax > 0 && vatAmt > 0 ? Math.round((vatAmt / preTax) * 100) : 0;
        const parsedPrice = rawQty > 0 ? Math.round(preTax / rawQty) : 20500;
        const parsedLiters = rawQty;

        const autoAccount = isPetro ? '1561' : '641';
        const detectedFuel = mainLine?.fuel_type || mainLine?.fuelCode || 'RON95_III';

        let defaultTankId = 'barem-ch01-b3';
        if (detectedFuel === 'DO_0001S') {
          defaultTankId = 'tank-ch01-do0001s';
        } else if (detectedFuel === 'DO_005S') {
          defaultTankId = 'barem-ch01-b2';
        } else if (detectedFuel === 'E5_RON92') {
          defaultTankId = 'barem-ch01-b3';
        }

        const initialAllocations = isPetro
          ? [{ id: Date.now(), station_id: 1, tank_id: defaultTankId, liters: parsedLiters || 15000 }]
          : [];

        setXmlForm({
          invoice_symbol: invSymbol,
          invoice_number: invNum,
          invoice_date: invDate.slice(0, 10),
          seller_name: sellerName,
          seller_tax_code: sellerMst,
          item_description: itemName,
          fuel_type: detectedFuel,
          liters: parsedLiters || 15000,
          unit_price: parsedPrice || 20500,
          pre_tax_amount: preTax || (parsedLiters || 15000) * (parsedPrice || 20500),
          vat_rate: vatRate,
          vat_amount: vatAmt,
          total_amount: totalAmt || preTax || 307500000,
          target_account: autoAccount,
          station_code: 'HSP-CH01',
          xml_file_name: file.name,
          allocations: initialAllocations,
          is_adjustment_decrease: Boolean(parsed.is_adjustment_decrease || parsed.isAdjustmentDecrease),
          adjustment_reason: parsed.adjustment_reason || '',
        });

        setXmlStatusBanner(`✓ Đã bóc tách thành công dữ liệu từ file XML "${file.name}"${parsed.total_bvmt > 0 ? ` (Bao gồm ${formatNum(parsed.total_bvmt)} đ Thuế BVMT cộng vào 1561)` : ''}!`);
      } catch (err) {
        setXmlStatusBanner(`⚠️ Không đọc được cấu trúc XML chuẩn, bạn có thể nhập nhanh vào khung bên dưới.`);
      }
    };
    reader.readAsText(file);
  };

  const handleSaveXmlInvoice = async (e) => {
    e.preventDefault();
    const isPetro = xmlForm.target_account === '1561';
    const totalAllocated = (Array.isArray(xmlForm.allocations) ? xmlForm.allocations : []).reduce(
      (sum, a) => sum + Number(a.liters || 0),
      0
    );
    const invoiceLiters = Number(xmlForm.liters || 0);

    if (isPetro && totalAllocated !== invoiceLiters) {
      const diff = totalAllocated - invoiceLiters;
      setXmlStatusBanner(
        `⚠️ Không thể lưu: Số lít phân bổ (${formatNum(totalAllocated)} L) chưa khớp với tổng lít trên hóa đơn XML (${formatNum(invoiceLiters)} L). Đang lệch ${formatNum(Math.abs(diff))} Lít!`
      );
      return;
    }

    await addXmlInputInvoice(xmlForm);
    setXmlStatusBanner(
      `✓ Đã ghi sổ hóa đơn ${xmlForm.invoice_symbol}/${xmlForm.invoice_number} (Nợ 1561/1331 - Có 331) và phân bổ thành công ${formatNum(invoiceLiters)} Lít xăng dầu về ${xmlForm.allocations?.length || 1} bồn chứa!`
    );
    setTimeout(() => setXmlStatusBanner(''), 6000);
  };

  const isDateInTaxPeriod = useCallback(
    (dateStr) => {
      if (!dateStr) return false;
      if (vatPeriodType === 'QUARTER') {
        const parts = (vatQuarter || 'Q4-2026').split('-');
        const q = parts[0] || 'Q4';
        const y = parts[1] || '2026';
        if (!dateStr.startsWith(y)) return false;
        const monthPart = dateStr.slice(5, 7);
        if (q === 'Q1') return ['01', '02', '03'].includes(monthPart);
        if (q === 'Q2') return ['04', '05', '06'].includes(monthPart);
        if (q === 'Q3') return ['07', '08', '09'].includes(monthPart);
        if (q === 'Q4') return ['10', '11', '12'].includes(monthPart);
        return false;
      }
      return dateStr.startsWith(taxPeriod);
    },
    [vatPeriodType, vatQuarter, taxPeriod]
  );

  const vatReturnSummary = useMemo(() => {
    // [22] Thuế GTGT còn được khấu trừ kỳ trước chuyển sang (TK 1331 kế thừa đa kỳ liên tục)
    const { fromDate, toDate } = getMonthDateRange(taxPeriod);
    const balance1331 = computeAccountBalance('1331', fromDate, toDate, openingBalances, allJournalEntries);
    const carryForwardPrev = Number(balance1331?.openDebit || 0);
    const box22 = vatBox22Override !== null ? Number(vatBox22Override) : carryForwardPrev;

    // Hàng hóa, dịch vụ Mua vào trong kỳ (NOTE 4 & TT 99)
    const monthXmls = (Array.isArray(xmlInputInvoices) ? xmlInputInvoices : []).filter((inv) =>
      isDateInTaxPeriod(inv.invoice_date)
    );
    const monthPurchases = (Array.isArray(purchaseInvoices) ? purchaseInvoices : []).filter((inv) =>
      isDateInTaxPeriod(inv.invoice_date)
    );
    const monthGdtInbound = (Array.isArray(gdtInvoices) ? gdtInvoices : [])
      .filter(
        (inv) =>
          String(inv?.direction || 'INBOUND').toUpperCase() === 'INBOUND' &&
          isDateInTaxPeriod(inv.invoice_date) &&
          !['CANCELLED', 'REPLACED'].includes(String(inv?.tct_status || 'ORIGINAL').toUpperCase()) &&
          String(inv?.accounting_status || '').toUpperCase() !== 'IGNORED'
      )
      .map((inv) => {
        const preTax = Number(inv.total_before_tax || 0) + Number(inv.env_tax_amount || 0);
        const vatAmt = Number(inv.total_tax || 0);
        const vatGroup = Number(inv.vat_group || 1);
        return {
          ...inv,
          serial: inv.invoice_series || '',
          pre_tax_amount: preTax > 0 ? preTax : Math.max(0, Number(inv.total_amount || 0) - vatAmt),
          vat_amount: vatAmt,
          vat_deductible: vatGroup !== 2 && vatGroup !== 5,
        };
      });

    // Khử trùng lặp giữa Hóa đơn XML đầu vào, Hóa đơn Mua vào và Kho HĐĐT (Single Source of Truth)
    const getInvoiceKey = (inv) => {
      if (inv.unique_key) return inv.unique_key;
      const taxCode = String(inv.seller_tax_code || '').trim();
      const serial = String(inv.serial || inv.invoice_symbol || inv.invoice_series || '').trim().toUpperCase();
      const no = String(inv.invoice_no || inv.invoice_number || '').trim().replace(/^0+(?=\d)/, '');
      if (taxCode && no) return `${taxCode}_${serial}_${no}`;
      return inv.id || `${inv.invoice_date}_${inv.pre_tax_amount}`;
    };

    const deduplicatedInvoicesMap = new Map();
    monthXmls.forEach((inv) => {
      deduplicatedInvoicesMap.set(getInvoiceKey(inv), inv);
    });
    monthPurchases.forEach((inv) => {
      const key = getInvoiceKey(inv);
      if (!deduplicatedInvoicesMap.has(key)) {
        deduplicatedInvoicesMap.set(key, inv);
      }
    });
    monthGdtInbound.forEach((inv) => {
      const key = getInvoiceKey(inv);
      if (!deduplicatedInvoicesMap.has(key)) {
        deduplicatedInvoicesMap.set(key, inv);
      }
    });

    const unifiedInboundInvoices = Array.from(deduplicatedInvoicesMap.values());

    // Loại trừ Nhóm 5 (HĐ bán hàng trực tiếp HKD Mẫu 2 / không kê khai 01/GTGT) khỏi chỉ tiêu [23] & [24]
    const declarableInboundInvoices = unifiedInboundInvoices.filter((inv) => Number(inv.vat_group || 1) !== 5);

    // [23] Giá trị của HHDV mua vào (chỉ tính các HĐ kê khai 01/GTGT)
    const box23 = declarableInboundInvoices.reduce((s, inv) => s + Number(inv.pre_tax_amount || 0), 0);

    // [24] Thuế GTGT của HHDV mua vào
    const box24 = declarableInboundInvoices.reduce((s, inv) => s + Number(inv.vat_amount || 0), 0);

    // [25] Tổng số thuế GTGT được khấu trừ kỳ này (loại trừ các HĐ vat_deductible === false, tức Nhóm 2 & 5)
    const box25 = declarableInboundInvoices
      .filter((inv) => inv.vat_deductible !== false)
      .reduce((s, inv) => s + Number(inv.vat_amount || 0), 0);

    // Hàng hóa, dịch vụ Bán ra trong kỳ (hợp nhất salesInvoices + gdtInvoices OUTBOUND, khử trùng 100%)
    const salesByKey = new Map();
    const getSalesKey = (inv) => {
      const serial = String(inv.serial || inv.invoice_serial || inv.invoice_series || '').trim().toUpperCase();
      const no = String(inv.invoice_no || inv.invoice_number || '').trim().replace(/^0+(?=\d)/, '');
      if (serial || no) return `${serial}_${no}`;
      return inv.id || `${inv.invoice_date}_${inv.total_amount}`;
    };

    (Array.isArray(salesInvoices) ? salesInvoices : [])
      .filter(
        (inv) =>
          isDateInTaxPeriod(inv.invoice_date) &&
          inv.invoice_status !== 'CANCELLED' &&
          inv.status !== 'CANCELLED' &&
          inv.invoice_status !== 'REPLACED'
      )
      .forEach((inv) => {
        salesByKey.set(getSalesKey(inv), inv);
      });

    (Array.isArray(gdtInvoices) ? gdtInvoices : [])
      .filter(
        (inv) =>
          String(inv?.direction || '').toUpperCase() === 'OUTBOUND' &&
          isDateInTaxPeriod(inv.invoice_date) &&
          !['CANCELLED', 'REPLACED'].includes(String(inv?.tct_status || 'ORIGINAL').toUpperCase()) &&
          String(inv?.accounting_status || '').toUpperCase() !== 'IGNORED'
      )
      .forEach((inv) => {
        const key = getSalesKey(inv);
        if (salesByKey.has(key)) return;
        const vatAmt = Number(inv.total_tax || 0);
        const totalAmt = Number(inv.total_amount || 0);
        const baseBeforeTax = Number(inv.total_before_tax || 0);
        const envTaxAmt = Number(inv.env_tax_amount || 0);
        const rawPreTax = baseBeforeTax + envTaxAmt;
        const preTax = rawPreTax > 0 ? rawPreTax : Math.max(0, totalAmt - vatAmt);
        const explicitLineRate = Array.isArray(inv.items) && inv.items.length === 1 ? inv.items[0]?.vat_rate : '';
        const vatRateStr = inferVatRateLabelFromAmounts({
          vatAmount: vatAmt,
          preTaxAmount: baseBeforeTax > 0 ? baseBeforeTax : Math.max(0, preTax - envTaxAmt),
          envTaxAmount: envTaxAmt,
          explicitRate: explicitLineRate,
        });
        const hasBuyerTax = Boolean(String(inv.buyer_tax_code || '').trim());
        salesByKey.set(key, {
          id: inv.id,
          serial: inv.invoice_series || '',
          invoice_no: inv.invoice_no || '',
          invoice_date: inv.invoice_date,
          buyer_name: inv.buyer_name || 'Khách lẻ',
          buyer_tax_code: inv.buyer_tax_code || '',
          total_pre_tax: preTax,
          total_vat: vatAmt,
          total_amount: totalAmt || preTax + vatAmt,
          vat_rate: vatRateStr,
          classification: hasBuyerTax ? 'B2B_CREDIT' : 'RETAIL',
          invoice_status: 'SIGNED',
        });
      });

    const validSales = Array.from(salesByKey.values());

    let box26 = 0; // HHDV không chịu thuế (KCT)
    let box27 = 0; // HHDV chịu thuế suất 0%
    let box28 = 0; // HHDV chịu thuế suất 5% (Doanh thu)
    let box29 = 0; // Thuế GTGT 5%
    let box30 = 0; // HHDV chịu thuế suất 8% (Doanh thu)
    let box31 = 0; // Thuế GTGT 8%
    let box32 = 0; // HHDV chịu thuế suất 10% (Doanh thu Xăng dầu)
    let box33 = 0; // Thuế GTGT 10%
    let box32a = 0; // HHDV không phải tính nộp thuế (KKKNT)

    validSales.forEach((inv) => {
      if (Array.isArray(inv.lines) && inv.lines.length > 0) {
        inv.lines.forEach((line) => {
          const preTax = Number(line.pre_tax_amount || line.amount || 0);
          const vat = Number(line.vat_amount || 0);
          const rate = String(line.vat_rate ?? inv.vat_rate ?? '');

          if (rate === 'KCT' || line.is_tax_exempt) {
            box26 += preTax;
          } else if (rate === '0' || rate === '0%') {
            box27 += preTax;
          } else if (rate === '5' || rate === '5%') {
            box28 += preTax;
            box29 += vat || Math.round(preTax * 0.05);
          } else if (rate === '8' || rate === '8%') {
            box30 += preTax;
            box31 += vat || Math.round(preTax * 0.08);
          } else if (rate === 'KKKNT') {
            box32a += preTax;
          } else {
            // Mặc định 10% cho xăng dầu & nhớt
            box32 += preTax;
            box33 += vat || Math.round(preTax * 0.1);
          }
        });
      } else {
        const preTax = Number(inv.total_pre_tax || 0);
        const vat = Number(inv.total_vat || 0);
        const rate = String(inv.vat_rate || '');

        if (rate === 'KCT') {
          box26 += preTax;
        } else if (rate === '0' || rate === '0%') {
          box27 += preTax;
        } else if (rate === '5' || rate === '5%') {
          box28 += preTax;
          box29 += vat || Math.round(preTax * 0.05);
        } else if (rate === '8' || rate === '8%') {
          box30 += preTax;
          box31 += vat || Math.round(preTax * 0.08);
        } else if (rate === 'KKKNT') {
          box32a += preTax;
        } else if (vat > 0) {
          box32 += preTax;
          box33 += vat;
        } else {
          box32a += preTax;
        }
      }
    });

    // Doanh thu ca xăng dầu lẻ từ shiftLogs
    const monthShifts = (Array.isArray(shiftLogs) ? shiftLogs : []).filter((sh) =>
      isDateInTaxPeriod(sh.shift_date)
    );
    const shiftsRevenue = monthShifts.reduce((s, sh) => s + Number(sh.egas_revenue || 0), 0);
    const salesRevenueKkknt = box32a > 0 ? box32a : shiftsRevenue;

    // Chỉ tiêu bổ sung theo Thông tư 89/2026/TT-BTC (hiệu lực 01/07/2026)
    const box32b = 0; // HHDV không tính vào giá tính thuế GTGT
    const box34a = 0; // HHDV không thuộc phạm vi điều chỉnh của pháp luật thuế GTGT

    // [34] Tổng doanh thu hàng hóa, dịch vụ bán ra
    const box34 = box26 + box27 + box28 + box30 + box32 + (box32a || 0) + box32b;

    // [35] Tổng thuế GTGT của hàng hóa, dịch vụ bán ra
    const box35 = box29 + box31 + box33;

    // [36] Thuế GTGT phát sinh trong kỳ ([35] - [25])
    const box36 = box35 - box25;

    // [40] Thuế GTGT còn phải nộp & [43] Thuế GTGT còn được khấu trừ chuyển kỳ sau
    let box40 = 0;
    let box43 = 0;
    if (box36 > box22) {
      box40 = box36 - box22;
      box43 = 0;
    } else {
      box40 = 0;
      box43 = Math.max(0, box22 - box36);
    }

    // Đối chiếu Sổ Cái tự động (GL Cross-Check theo TT 99)
    const periodEntries = (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter((je) =>
      isDateInTaxPeriod(je.entry_date || je.date)
    );
    const gl1331Debit = periodEntries
      .filter((je) => je.debit_account === '1331' || (je.debit_account && je.debit_account.startsWith('1331')))
      .reduce((s, je) => s + Number(je.amount || 0), 0);
    const gl33311Credit = periodEntries
      .filter((je) => je.credit_account === '33311' || je.credit_account === '3331' || (je.credit_account && je.credit_account.startsWith('3331')))
      .reduce((s, je) => s + Number(je.amount || 0), 0);

    const diffDeductible = box25 - gl1331Debit;
    const diffOutput = box35 - gl33311Credit;
    const isVatInMatched = Math.abs(diffDeductible) < 1000;
    const isVatOutMatched = Math.abs(diffOutput) < 1000;
    const isGlMatched = isVatInMatched && isVatOutMatched;

    return {
      carryForwardPrev,
      box22,
      box23,
      box24,
      box25,
      box26,
      box27,
      box28,
      box29,
      box30,
      box31,
      box32,
      box33,
      box32a,
      box32b,
      box34a,
      box34,
      box35,
      box36,
      box40,
      box43,
      purchasePreTax: box23,
      purchaseVat: box24,
      salesRevenueKkknt,
      outputVatPayable: box40,
      remainingDeductible: box43,
      monthXmls,
      validSales,
      // GL
      gl1331Debit,
      gl33311Credit,
      diffDeductible,
      diffOutput,
      isVatInMatched,
      isVatOutMatched,
      isGlMatched,
    };
  }, [
    openingBalances,
    xmlInputInvoices,
    purchaseInvoices,
    salesInvoices,
    gdtInvoices,
    shiftLogs,
    allJournalEntries,
    vatBox22Override,
    isDateInTaxPeriod,
  ]);

  const handleExportVatExcel = async () => {
    const periodLabel = vatPeriodType === 'QUARTER' ? vatQuarter : taxPeriod;
    const wb = XLSX.utils.book_new();

    const legalName = systemConfig?.companyLegal?.companyName || 'CHƯA CẤU HÌNH TÊN DOANH NGHIỆP';
    const legalTax = systemConfig?.companyLegal?.taxCode || 'CHƯA CẤU HÌNH MST';
    const vatRows = [
      [`BẢNG TỔNG HỢP TỜ KHAI THUẾ GTGT (MẪU 01/GTGT — ${vatCircularMeta.shortLabel.toUpperCase()})`],
      ['Kỳ kê khai:', periodLabel, 'Đơn vị nộp:', legalName],
      ['Mã số thuế:', legalTax, 'Căn cứ pháp lý:', vatCircularMeta.fullCitation],
      [],
      ['Chỉ Tiêu Tờ Khai 01/GTGT', 'Mã Chỉ Tiêu', 'Giá Trị HHDV (VNĐ)', 'Thuế GTGT (VNĐ)', 'Căn Cứ Hạch Toán / Ghi Chú'],
      ['Không phát sinh hoạt động mua, bán trong kỳ', '[21]', '', '', 'Không'],
      ['Thuế GTGT còn được khấu trừ kỳ trước chuyển sang', '[22]', '', vatReturnSummary.box22, 'Dư Nợ đầu kỳ TK 1331'],
      ['Giá trị của HHDV mua vào trong kỳ', '[23]', vatReturnSummary.box23, '', 'Hóa đơn mua vào & XML (đã loại Nhóm 5)'],
      ['Thuế GTGT của HHDV mua vào trong kỳ', '[24]', '', vatReturnSummary.box24, 'Tổng thuế GTGT hóa đơn mua'],
      ['Tổng số thuế GTGT được khấu trừ kỳ này', '[25]', '', vatReturnSummary.box25, 'Hóa đơn đủ điều kiện khấu trừ'],
      ['Hàng hóa, dịch vụ bán ra không chịu thuế (KCT)', '[26]', vatReturnSummary.box26, '', 'HHDV không chịu thuế'],
      ['Hàng hóa, dịch vụ bán ra chịu thuế suất 0%', '[27]', vatReturnSummary.box27, '', 'HHDV xuất khẩu thuế 0%'],
      ['Hàng hóa, dịch vụ bán ra chịu thuế suất 5%', '[28]', vatReturnSummary.box28, '', 'Doanh thu 5%'],
      ['Thuế GTGT của HHDV bán ra chịu thuế suất 5%', '[29]', '', vatReturnSummary.box29, 'Thuế GTGT 5%'],
      ['Hàng hóa, dịch vụ bán ra chịu thuế suất 8%', '[30]', vatReturnSummary.box30, '', 'Doanh thu 8% (NQ giảm thuế)'],
      ['Thuế GTGT của HHDV bán ra chịu thuế suất 8%', '[31]', '', vatReturnSummary.box31, 'Thuế GTGT 8%'],
      ['Hàng hóa, dịch vụ bán ra chịu thuế suất 10%', '[32]', vatReturnSummary.box32, '', 'Doanh thu 10% (Xăng dầu)'],
      ['Thuế GTGT của HHDV bán ra chịu thuế suất 10%', '[33]', '', vatReturnSummary.box33, 'Thuế GTGT 10%'],
      ['Hàng hóa, dịch vụ bán ra không phải kê khai, tính nộp thuế GTGT', '[32a]', vatReturnSummary.box32a, '', 'KKKNT'],
      ...(vatCircularMeta.code === 'TT89'
        ? [
            ['Hàng hóa, dịch vụ không tính vào giá tính thuế GTGT (TT89)', '[32b]', vatReturnSummary.box32b || 0, '', 'Chỉ tiêu mới theo TT 89/2026/TT-BTC'],
          ]
        : []),
      ['Tổng doanh thu hàng hóa, dịch vụ bán ra', '[34]', vatReturnSummary.box34, '', vatCircularMeta.code === 'TT89' ? '[26]+[27]+[28]+[30]+[32]+[32a]+[32b]' : '[26]+[27]+[28]+[30]+[32]+[32a]'],
      ...(vatCircularMeta.code === 'TT89'
        ? [
            ['Hàng hóa, dịch vụ không thuộc phạm vi điều chỉnh của pháp luật thuế GTGT (TT89)', '[34a]', vatReturnSummary.box34a || 0, '', 'Chỉ tiêu mới theo TT 89/2026/TT-BTC'],
          ]
        : []),
      ['Tổng thuế GTGT của hàng hóa, dịch vụ bán ra', '[35]', '', vatReturnSummary.box35, '[29]+[31]+[33]'],
      ['Thuế GTGT phát sinh trong kỳ', '[36]', '', vatReturnSummary.box36, '[35] - [25]'],
      ['Thuế GTGT còn phải nộp trong kỳ', '[40]', '', vatReturnSummary.box40, 'Số thuế phải nộp vào NSNN'],
      ['Thuế GTGT còn được khấu trừ chuyển kỳ sau', '[43]', '', vatReturnSummary.box43, 'Số thuế tiếp tục khấu trừ'],
    ];

    const wsVat = XLSX.utils.aoa_to_sheet(vatRows);
    XLSX.utils.book_append_sheet(wb, wsVat, '01_GTGT');

    const salesRows = [
      ['BẢNG KÊ HÓA ĐƠN ĐIỆN TỬ BÁN RA (M-INVOICE)'],
      ['Kỳ kê khai:', periodLabel],
      [],
      ['Ký Hiệu', 'Số HĐ', 'Ngày Lập', 'Tên Khách Hàng', 'Mã Số Thuế', 'Doanh Thu Chưa Thuế', 'Thuế GTGT', 'Tổng Thanh Toán', 'Trạng Thái'],
      ...(vatReturnSummary.validSales || []).map((inv) => [
        inv.serial,
        inv.invoice_no,
        inv.invoice_date,
        inv.buyer_name,
        inv.buyer_tax_code || '',
        inv.total_pre_tax || 0,
        inv.total_vat || 0,
        inv.total_amount || 0,
        inv.invoice_status === 'CANCELLED' ? 'Đã hủy' : 'Đã ký',
      ]),
    ];
    const exportActorRole = userProfile?.role_code || userProfile?.role;
    if (!canExportReport(exportActorRole, 'TAX_DECLARATION')) {
      notifyUiError('Bạn không có quyền xuất Tờ khai Thuế 01/GTGT.');
      return;
    }
    const footerTxt = buildExportFooterText({
      actorName: userProfile?.full_name || userProfile?.name || 'Kế toán viên',
      actorRole: exportActorRole,
    });
    const wsSales = XLSX.utils.aoa_to_sheet([...salesRows, [], [footerTxt]]);
    XLSX.utils.book_append_sheet(wb, wsSales, 'Bang_Ke_Ban_Ra');

    await exportExcelWithAudit({
      reportType: 'TAX_DECLARATION',
      reportName: 'Tờ khai thuế 01/GTGT & Bảng kê bán ra',
      periodLabel,
      fileName: `To_Khai_01_GTGT_HTKK_HaSonPetro_${periodLabel}.xlsx`,
      actor: userProfile,
      skipDownload: true,
    });
    XLSX.writeFile(wb, `To_Khai_01_GTGT_HTKK_HaSonPetro_${periodLabel}.xlsx`);
  };

  const handleExportVatCsvForHtkk = () => {
    const periodLabel = vatPeriodType === 'QUARTER' ? vatQuarter : taxPeriod;
    const lines = [
      'Chi Tieu To Khai 01/GTGT,Ma Chi Tieu,Gia Tri HHDV (VND),Thue GTGT (VND)',
      `"Khong phat sinh hoat dong mua ban trong ky",[21],,`,
      `"Thue GTGT con duoc khau tru ky truoc chuyen sang",[22],,${vatReturnSummary.box22}`,
      `"Gia tri hang hoa dich vu mua vao trong ky",[23],${vatReturnSummary.box23},`,
      `"Thue GTGT cua hang hoa dich vu mua vao",[24],,${vatReturnSummary.box24}`,
      `"Tong so thue GTGT duoc khau tru ky nay",[25],,${vatReturnSummary.box25}`,
      `"HHDV ban ra khong chiu thue (KCT)",[26],${vatReturnSummary.box26},`,
      `"HHDV ban ra chiu thue suat 0%",[27],${vatReturnSummary.box27},`,
      `"HHDV ban ra chiu thue suat 5%",[28],${vatReturnSummary.box28},`,
      `"Thue GTGT cua HHDV 5%",[29],,${vatReturnSummary.box29}`,
      `"HHDV ban ra chiu thue suat 8%",[30],${vatReturnSummary.box30},`,
      `"Thue GTGT cua HHDV 8%",[31],,${vatReturnSummary.box31}`,
      `"HHDV ban ra chiu thue suat 10%",[32],${vatReturnSummary.box32},`,
      `"Thue GTGT cua HHDV 10%",[33],,${vatReturnSummary.box33}`,
      `"HHDV ban ra khong phai ke khai tinh nop thue (KKKNT)",[32a],${vatReturnSummary.box32a},`,
      ...(vatCircularMeta.code === 'TT89' ? [`"HHDV khong tinh vao gia tinh thue GTGT (TT89)",[32b],${vatReturnSummary.box32b || 0},`] : []),
      `"Tong doanh thu HHDV ban ra",[34],${vatReturnSummary.box34},`,
      ...(vatCircularMeta.code === 'TT89' ? [`"HHDV khong thuoc pham vi dieu chinh thue GTGT (TT89)",[34a],${vatReturnSummary.box34a || 0},`] : []),
      `"Tong thue GTGT cua HHDV ban ra",[35],,${vatReturnSummary.box35}`,
      `"Thue GTGT phat sinh trong ky",[36],,${vatReturnSummary.box36}`,
      `"Thue GTGT con phai nop trong ky",[40],,${vatReturnSummary.box40}`,
      `"Thue GTGT con duoc khau tru chuyen ky sau",[43],,${vatReturnSummary.box43}`,
    ];
    const csvContent = 'data:text/csv;charset=utf-8,\uFEFF' + lines.join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', `To_Khai_01_GTGT_HTKK_HaSonPetro_${periodLabel}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const bankJournalRows = useMemo(() => {
    return allJournalEntries.filter(
      (je) => je.debit_account === '1121' || je.credit_account === '1121'
    );
  }, [allJournalEntries]);

  const totalAllocatedLiters = useMemo(() => {
    return (Array.isArray(xmlForm.allocations) ? xmlForm.allocations : []).reduce(
      (sum, a) => sum + Number(a.liters || 0),
      0
    );
  }, [xmlForm.allocations]);

  // --------------------------------------------------------------------------
  // LOGIC TRUNG TÂM 7 SỔ KẾ TOÁN TT99, DRILL-DOWN & XUẤT BẢN CUỐI NĂM
  // --------------------------------------------------------------------------
  const bookDateRange = useMemo(() => {
    if (bookPeriodType === 'MONTH') {
      const ym = bookMonth || '2026-11';
      return { start: `${ym}-01`, end: getLastDayOfMonth(ym), label: `Tháng ${ym.slice(5, 7)}/${ym.slice(0, 4)}` };
    }
    if (bookPeriodType === 'QUARTER') {
      const m = /^Q([1-4])-(\d{4})$/.exec(String(bookQuarter || '').trim());
      const qNum = m ? Number(m[1]) : 4;
      const y = m ? m[2] : '2026';
      const roman = ['I', 'II', 'III', 'IV'][qNum - 1] || 'IV';
      const ranges = {
        1: [`${y}-01-01`, `${y}-03-31`],
        2: [`${y}-04-01`, `${y}-06-30`],
        3: [`${y}-07-01`, `${y}-09-30`],
        4: [`${y}-10-01`, `${y}-12-31`],
      };
      const [start, end] = ranges[qNum] || ranges[4];
      return { start, end, label: `Quý ${roman}/${y}` };
    }
    if (bookPeriodType === 'YEAR') {
      const y = bookYear || '2026';
      return { start: `${y}-01-01`, end: `${y}-12-31`, label: `Năm Tài Chính ${y}` };
    }
    return {
      start: bookFromDate || '2026-11-01',
      end: bookToDate || '2026-11-30',
      label: `Từ ngày ${bookFromDate} đến ${bookToDate}`,
    };
  }, [bookPeriodType, bookMonth, bookQuarter, bookYear, bookFromDate, bookToDate]);

  const postedJournalEntries = useMemo(() => {
    return (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter((e) => {
      if (!e) return false;
      const st = String(e.doc_status || e.status || 'POSTED').toUpperCase();
      return st !== 'DRAFT' && st !== 'PENDING' && st !== 'VOIDED';
    });
  }, [allJournalEntries]);

  const matchBookEntryStation = useCallback(
    (e) => {
      if (!bookStation || bookStation === 'ALL') return true;
      const targetUpper = String(bookStation).toUpperCase();
      const entryCode = String(e?.station_code || '').toUpperCase();
      if (entryCode && entryCode === targetUpper) return true;
      const matchedSt = (stations || []).find(
        (s) =>
          String(s.station_code || s.code || '').toUpperCase() === targetUpper ||
          String(s.id) === String(bookStation)
      );
      if (matchedSt && e?.station_id && String(e.station_id) === String(matchedSt.id)) return true;
      return false;
    },
    [bookStation, stations]
  );

  const bookFilteredEntries = useMemo(() => {
    return postedJournalEntries
      .filter((e) => {
        const d = String(e.entry_date || e.date || '').slice(0, 10);
        if (!d || d < bookDateRange.start || d > bookDateRange.end) return false;
        return matchBookEntryStation(e);
      })
      .sort(
        (a, b) =>
          String(a.entry_date || '').localeCompare(String(b.entry_date || '')) ||
          String(a.voucher_no || a.id || '').localeCompare(String(b.voucher_no || b.id || ''))
      );
  }, [postedJournalEntries, bookDateRange, matchBookEntryStation]);

  const { bookCdpsRows, bookCdpsTotals } = useMemo(() => {
    const openList = extractOpeningAccountsList(openingBalances);

    const priorEntries = postedJournalEntries.filter((e) => {
      const d = String(e.entry_date || e.date || '').slice(0, 10);
      if (!d || d >= bookDateRange.start) return false;
      return matchBookEntryStation(e);
    });

    let totalInitDebit = 0;
    let totalInitCredit = 0;
    let totalPeriodDebit = 0;
    let totalPeriodCredit = 0;
    let totalCloseDebit = 0;
    let totalCloseCredit = 0;

    const rows = effectiveCdpsAccounts.map((acc) => {
      const matchedObs = openList.filter(
        (o) => normalizeAccountForCdps(o.account_code || o.accountCode || o.code) === acc.code
      );
      let initD = matchedObs.reduce((s, o) => s + Number(o.opening_debit ?? o.debitOpening ?? o.initial_debit ?? 0), 0);
      let initC = matchedObs.reduce((s, o) => s + Number(o.opening_credit ?? o.creditOpening ?? o.initial_credit ?? 0), 0);

      priorEntries.forEach((e) => {
        if (normalizeAccountForCdps(e.debit_account) === acc.code) initD += Number(e.amount || 0);
        if (normalizeAccountForCdps(e.credit_account) === acc.code) initC += Number(e.amount || 0);
      });

      if (initD >= initC) {
        initD = initD - initC;
        initC = 0;
      } else {
        initC = initC - initD;
        initD = 0;
      }

      let pDebit = 0;
      let pCredit = 0;
      bookFilteredEntries.forEach((e) => {
        if (normalizeAccountForCdps(e.debit_account) === acc.code) pDebit += Number(e.amount || 0);
        if (normalizeAccountForCdps(e.credit_account) === acc.code) pCredit += Number(e.amount || 0);
      });

      const netEnd = (initD + pDebit) - (initC + pCredit);
      const closeD = netEnd > 0 ? netEnd : 0;
      const closeC = netEnd < 0 ? Math.abs(netEnd) : 0;

      totalInitDebit += initD;
      totalInitCredit += initC;
      totalPeriodDebit += pDebit;
      totalPeriodCredit += pCredit;
      totalCloseDebit += closeD;
      totalCloseCredit += closeC;

      return {
        code: acc.code,
        name: acc.name,
        type: acc.type,
        initDebit: initD,
        initCredit: initC,
        periodDebit: pDebit,
        periodCredit: pCredit,
        closeDebit: closeD,
        closeCredit: closeC,
        hasActivity: initD > 0 || initC > 0 || pDebit > 0 || pCredit > 0 || closeD > 0 || closeC > 0,
      };
    });

    return {
      bookCdpsRows: rows,
      bookCdpsTotals: {
        initDebit: totalInitDebit,
        initCredit: totalInitCredit,
        periodDebit: totalPeriodDebit,
        periodCredit: totalPeriodCredit,
        closeDebit: totalCloseDebit,
        closeCredit: totalCloseCredit,
      },
    };
  }, [effectiveCdpsAccounts, openingBalances, postedJournalEntries, matchBookEntryStation, bookDateRange, bookFilteredEntries]);

  const { bookSoCaiRows, bookSoCaiTotals, bookSoCaiInitial } = useMemo(() => {
    const targetAcc = normalizeAccountForCdps(selectedBookAccount);
    const cdpsRow = bookCdpsRows.find((r) => r.code === targetAcc) || {};
    const initDebit = Number(cdpsRow.initDebit || 0);
    const initCredit = Number(cdpsRow.initCredit || 0);
    const isDebitSide = initDebit >= initCredit;
    let running = isDebitSide ? initDebit - initCredit : initCredit - initDebit;

    let totDebit = 0;
    let totCredit = 0;

    const matched = bookFilteredEntries.filter(
      (e) => normalizeAccountForCdps(e.debit_account) === targetAcc || normalizeAccountForCdps(e.credit_account) === targetAcc
    );

    const rows = matched.map((e) => {
      const isDebit = normalizeAccountForCdps(e.debit_account) === targetAcc;
      const debitAmt = isDebit ? Number(e.amount || 0) : 0;
      const creditAmt = !isDebit ? Number(e.amount || 0) : 0;
      totDebit += debitAmt;
      totCredit += creditAmt;

      if (isDebitSide) {
        running = running + debitAmt - creditAmt;
      } else {
        running = running + creditAmt - debitAmt;
      }

      return {
        id: e.id,
        date: e.entry_date,
        voucher_no: e.voucher_no || `CT-${e.id}`,
        description: e.description,
        contra: isDebit ? e.credit_account : e.debit_account,
        debit: debitAmt,
        credit: creditAmt,
        balance: Math.abs(running),
        side: running >= 0 ? (isDebitSide ? 'Nợ' : 'Có') : (isDebitSide ? 'Có' : 'Nợ'),
      };
    });

    return {
      bookSoCaiRows: rows,
      bookSoCaiTotals: { debit: totDebit, credit: totCredit },
      bookSoCaiInitial: { debit: initDebit, credit: initCredit, isDebitSide },
    };
  }, [selectedBookAccount, bookCdpsRows, bookFilteredEntries]);

  const { bookCashBankRows, bookCashBankTotals, bookCashBankInitial } = useMemo(() => {
    const acc = selectedCashBankBook; // '1111' | '1121'
    const isCashOrBankMatch = (code) => {
      const c = String(code || '').trim();
      return c === acc || c.startsWith(`${acc}.`) || c.startsWith(`${acc}-`);
    };
    const matchedCdpsRows = bookCdpsRows.filter((r) => isCashOrBankMatch(r.code));
    const initVal = matchedCdpsRows.reduce((s, r) => s + Number(r.initDebit || 0) - Number(r.initCredit || 0), 0);
    let running = initVal;

    let totalIn = 0;
    let totalOut = 0;

    const matched = bookFilteredEntries.filter(
      (e) => isCashOrBankMatch(e.debit_account) || isCashOrBankMatch(e.credit_account)
    );

    const rows = matched.map((e) => {
      const isReceipt = isCashOrBankMatch(e.debit_account);
      const inAmt = isReceipt ? Number(e.amount || 0) : 0;
      const outAmt = !isReceipt ? Number(e.amount || 0) : 0;
      totalIn += inAmt;
      totalOut += outAmt;
      running = running + inAmt - outAmt;

      return {
        id: e.id,
        date: e.entry_date,
        voucher_no: e.voucher_no || (isReceipt ? `PT-${e.id}` : `PC-${e.id}`),
        description: e.description,
        contra: isReceipt ? e.credit_account : e.debit_account,
        inAmount: inAmt,
        outAmount: outAmt,
        runningBalance: running,
      };
    });

    return {
      bookCashBankRows: rows,
      bookCashBankTotals: { in: totalIn, out: totalOut, closing: running },
      bookCashBankInitial: initVal,
    };
  }, [selectedCashBankBook, bookCdpsRows, bookFilteredEntries]);

  const bookPartnerSummary = useMemo(() => {
    const mergedPartners = [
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
    const scopedEntries = postedJournalEntries.filter(matchBookEntryStation);
    const partnerMap = computePartnerBalances(
      bookDateRange.start,
      bookDateRange.end,
      openingBalances,
      scopedEntries,
      mergedPartners
    );
    const computedRows = Object.values(partnerMap || {});

    if (selectedPartnerSide === '131') {
      return computedRows
        .filter((r) => {
          const role = String(r.role || '').toUpperCase();
          const hasAr =
            r.ar_open_debit || r.ar_open_credit || r.ar_period_debit || r.ar_period_credit;
          return hasAr || role === 'CUSTOMER' || role === 'BOTH' || !role;
        })
        .map((r) => ({
          id: r.partner_id,
          code: r.partner_code || r.tax_code || r.partner_id,
          name: r.name || r.partner_code,
          taxCode: r.tax_code || '',
          initDebit: Number(r.ar_open_debit || 0),
          initCredit: Number(r.ar_open_credit || 0),
          psDebit: Number(r.ar_period_debit || 0),
          psCredit: Number(r.ar_period_credit || 0),
          closeDebit: Number(r.ar_close_debit || 0),
          closeCredit: Number(r.ar_close_credit || 0),
        }));
    } else {
      return computedRows
        .filter((r) => {
          const role = String(r.role || '').toUpperCase();
          const hasAp =
            r.ap_open_debit || r.ap_open_credit || r.ap_period_debit || r.ap_period_credit;
          return hasAp || role === 'SUPPLIER' || role === 'VENDOR' || role === 'BOTH';
        })
        .map((r) => ({
          id: r.partner_id,
          code: r.partner_code || r.tax_code || r.partner_id,
          name: r.name || r.partner_code,
          taxCode: r.tax_code || '',
          initDebit: Number(r.ap_open_debit || 0),
          initCredit: Number(r.ap_open_credit || 0),
          psDebit: Number(r.ap_period_debit || 0),
          psCredit: Number(r.ap_period_credit || 0),
          closeDebit: Number(r.ap_close_debit || 0),
          closeCredit: Number(r.ap_close_credit || 0),
        }));
    }
  }, [selectedPartnerSide, creditCustomers, partners, openingBalances, postedJournalEntries, matchBookEntryStation, bookDateRange]);

  const bookInventoryRows = useMemo(() => {
    // Tổng hợp Sổ NXT Kho Hàng Hóa (S10-DN) chuẩn TT99:
    // - Hợp nhất mã chuẩn xăng dầu (DO-005S-M2 <-> DO005 <-> DO_005S, DO-0001S-M5 <-> Dau0001SV <-> DO_0001S, RON95_III <-> RON95...)
    // - Loại bỏ hoàn toàn dịch vụ (DICH_VU / DV-*) và dòng UUID rác
    // - Nguồn Nhập kỳ này: tankDeliveries + purchaseInvoices (INVENTORY_STOCK / 1561) trong kỳ bookDateRange (chống trùng)
    // - Nguồn Xuất kỳ này: Chốt ca M16 trong kỳ; nếu kỳ chưa có M16 -> lấy tự động từ salesInvoices.items
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const isServiceCodeOrType = (code, type) => {
      const t = String(type || '').toUpperCase();
      if (t === 'DICH_VU' || t === 'SERVICE') return true;
      return /^DV[-_]/i.test(String(code || '').trim());
    };
    const toCanonicalKey = (rawCode) => {
      const clean = String(rawCode || '').trim();
      if (!clean || UUID_RE.test(clean)) return '';
      const norm = normalizeFuelKey(clean);
      if (STANDARD_FUELS[norm]) return norm;
      return clean.toUpperCase();
    };

    const inRange = (rawDate) => {
      const d = String(rawDate || '').slice(0, 10);
      if (!d) return false;
      if (bookDateRange?.start && d < bookDateRange.start) return false;
      if (bookDateRange?.end && d > bookDateRange.end) return false;
      return true;
    };
    const matchedBookStation = (stations || []).find(
      (s) =>
        String(s.station_code || '').toUpperCase() === String(bookStation || '').toUpperCase() ||
        String(s.id) === String(bookStation || '')
    );
    const matchedBookStCode = String(matchedBookStation?.station_code || bookStation || '').toUpperCase();
    const matchBookStation = (row) => {
      if (!bookStation || bookStation === 'ALL') return true;
      const stCode = String(row?.station_code || '').toUpperCase();
      const stId = String(row?.station_id || '');
      if (!stCode && !stId) return true;
      if (stCode && stCode === matchedBookStCode) return true;
      if (stId && stId.toUpperCase() === matchedBookStCode) return true;
      if (matchedBookStation && stId && String(matchedBookStation.id) === stId) return true;
      return false;
    };
    const matchBookOpeningStation = (row) => {
      if (!bookStation || bookStation === 'ALL') return true;
      const stCode = String(row?.station_code || '').trim().toUpperCase();
      const stId = String(row?.station_id || '').trim();
      if ((!stId || stId.toUpperCase() === 'ALL') && (!stCode || stCode === 'ALL')) return false;
      if (stCode && stCode === matchedBookStCode) return true;
      if (stId && stId.toUpperCase() === matchedBookStCode) return true;
      if (matchedBookStation && stId && String(matchedBookStation.id) === stId) return true;
      return false;
    };

    const itemMap = new Map();
    const upsertCatalogItem = (rawCode, { displayCode, name, unit, openQty = 0, openVal = 0, unitCost = 0, itemType = '' }) => {
      const key = toCanonicalKey(rawCode);
      if (!key || isServiceCodeOrType(displayCode || rawCode, itemType)) return;
      const resolvedVal = openVal > 0 ? openVal : Math.round(openQty * unitCost);
      const resolvedCost = unitCost > 0 ? unitCost : openQty > 0 ? Math.round(resolvedVal / openQty) : 0;
      const existing = itemMap.get(key);
      if (existing) {
        if (openQty > 0 || resolvedVal > 0) {
          existing.openQty += openQty;
          existing.openVal += resolvedVal;
          existing.unitCost = existing.openQty > 0 ? Math.round(existing.openVal / existing.openQty) : existing.unitCost;
        }
        if ((!existing.displayCode || existing.displayCode === key) && displayCode && !UUID_RE.test(displayCode)) {
          existing.displayCode = displayCode;
        }
        if ((!existing.name || existing.name === existing.displayCode) && name) {
          existing.name = name;
        }
      } else {
        itemMap.set(key, {
          key,
          displayCode: displayCode && !UUID_RE.test(displayCode) ? displayCode : STANDARD_FUELS[key]?.item_code || key,
          name: name || STANDARD_FUELS[key]?.fuel_name || displayCode || key,
          unit: unit || (STANDARD_FUELS[key] ? 'Lít' : 'Cái'),
          openQty,
          openVal: resolvedVal,
          unitCost: resolvedCost,
        });
      }
    };

    // 1. Tồn kho đầu kỳ (openingBalances.inventory) — lọc CHẶT theo trạm đang xem (CH18 không dính tồn đầu CH22)
    const openInvList = (Array.isArray(openingBalances?.inventory) ? openingBalances.inventory : []).filter((inv) =>
      matchBookOpeningStation(inv)
    );
    openInvList.forEach((inv) => {
      const rawCode = String(inv.item_code || inv.fuel_type || inv.code || '').trim();
      if (!rawCode) return;
      const qty = Number(inv.opening_qty ?? inv.qty ?? 0);
      const val = Number(inv.opening_value ?? inv.value ?? 0);
      const cost = Number(inv.unit_cost || 0) || (qty > 0 ? Math.round(val / qty) : 0);
      upsertCatalogItem(rawCode, {
        displayCode: rawCode,
        name: inv.item_name || inv.fuel_name || rawCode,
        unit: inv.unit || 'Lít',
        openQty: qty,
        openVal: val,
        unitCost: cost,
        itemType: inv.item_type,
      });
    });

    // 2. Danh mục xăng dầu & VTHH tồn kho (bỏ hoàn toàn DICH_VU và UUID)
    const fuelCats = Array.isArray(systemConfig?.fuelCategories) ? systemConfig.fuelCategories : [];
    fuelCats.forEach((fc) => {
      const rawCode = String(fc.item_code || fc.code || '').trim();
      if (!rawCode || UUID_RE.test(rawCode)) return;
      upsertCatalogItem(rawCode, {
        displayCode: rawCode,
        name: fc.item_name || fc.fuel_name || fc.name || rawCode,
        unit: fc.unit || 'Lít',
        openQty: Number(fc.opening_qty || 0),
        unitCost: Number(fc.opening_unit_cost || 0),
        itemType: fc.item_type,
      });
    });

    (itemsCatalog || []).forEach((it) => {
      const rawCode = String(it.item_code || it.code || '').trim();
      if (!rawCode || UUID_RE.test(rawCode)) return;
      upsertCatalogItem(rawCode, {
        displayCode: rawCode,
        name: it.item_name || it.name || rawCode,
        unit: it.unit || 'Cái',
        openQty: Number(it.opening_qty || 0),
        unitCost: Number(it.unit_cost || it.cost_price || 0),
        itemType: it.item_type,
      });
    });

    // 3. Nguồn Nhập kho trong kỳ: tankDeliveries + purchaseInvoices (INVENTORY_STOCK)
    const periodDeliveries = (tankDeliveries || []).filter(
      (td) => inRange(td.delivery_date || td.invoice_date || td.created_at) && matchBookStation(td)
    );
    const deliveryPiIds = new Set(periodDeliveries.map((d) => d.purchase_invoice_id).filter(Boolean).map(String));
    const deliveryInvNos = new Set(periodDeliveries.map((d) => String(d.invoice_no || '').trim()).filter(Boolean));

    const inboundByKey = new Map();
    const addInbound = (rawCode, qty, val, nameFallback = '') => {
      const key = toCanonicalKey(rawCode);
      if (!key || qty <= 0) return;
      if (!itemMap.has(key)) {
        upsertCatalogItem(rawCode, { displayCode: rawCode, name: nameFallback || rawCode, unit: 'Lít' });
      }
      const cur = inboundByKey.get(key) || { qty: 0, val: 0 };
      cur.qty += qty;
      cur.val += val;
      inboundByKey.set(key, cur);
    };

    periodDeliveries.forEach((td) => {
      const rawCode = td.item_code || td.fuel_code || td.fuel_type || '';
      const qty = Number(td.actual_liters ?? td.liters ?? 0);
      const val = Number(td.amount ?? td.pre_tax_amount ?? 0) || Math.round(qty * Number(td.unit_price || 0));
      addInbound(rawCode, qty, val, td.fuel_name);
    });

    (purchaseInvoices || []).forEach((pi) => {
      if (!pi) return;
      const st = String(pi.status || '').toUpperCase();
      if (st === 'REVERSED' || st === 'VOIDED' || st === 'DRAFT') return;
      const pm = String(pi.posting_mode || '').toUpperCase();
      if (pm && pm !== 'INVENTORY_STOCK') return;
      if (!inRange(pi.invoice_date || pi.created_at) || !matchBookStation(pi)) return;
      if (pi.id && deliveryPiIds.has(String(pi.id))) return;
      if (pi.invoice_no && deliveryInvNos.has(String(pi.invoice_no).trim())) return;
      extractFuelMovementsFromInvoice(pi, itemsCatalog).forEach((mv) => {
        addInbound(mv.fuel_type || mv.item_code, Number(mv.liters || 0), Number(mv.amount || 0), mv.fuel_name);
      });
    });

    // 4. Nguồn Xuất kho trong kỳ: Chốt ca M16 hoặc salesInvoices (nếu kỳ chưa có M16)
    const periodShifts = (shiftLogs || []).filter(
      (sh) => inRange(sh.shift_date || sh.date) && matchBookStation(sh)
    );
    const outboundByKey = new Map();
    const addOutbound = (rawCode, qty, nameFallback = '') => {
      const key = toCanonicalKey(rawCode);
      if (!key || qty <= 0) return;
      if (!itemMap.has(key)) {
        upsertCatalogItem(rawCode, { displayCode: rawCode, name: nameFallback || rawCode, unit: 'Lít' });
      }
      outboundByKey.set(key, (outboundByKey.get(key) || 0) + qty);
    };

    if (periodShifts.length > 0) {
      periodShifts.forEach((sh) => {
        const readings = Array.isArray(sh.pump_meters || sh.pumpReadings || sh.nozzle_readings || sh.readings)
          ? sh.pump_meters || sh.pumpReadings || sh.nozzle_readings || sh.readings
          : [];
        readings.forEach((pm) => {
          if (pm.is_internal) return;
          const q = Number(
            pm.liters_sold ??
              pm.sold_liters ??
              pm.total_liters ??
              pm.volume_liters ??
              Math.max(0, Number(pm.closing_meter ?? pm.mech_close ?? 0) - Number(pm.opening_meter ?? pm.mech_open ?? 0))
          );
          addOutbound(pm.fuel_type || pm.item_code || pm.fuel_code, q);
        });
      });
    } else {
      (salesInvoices || []).forEach((si) => {
        if (!si) return;
        const st = String(si.status || '').toUpperCase();
        if (st === 'REVERSED' || st === 'VOIDED' || st === 'DRAFT') return;
        if (!inRange(si.invoice_date || si.created_at) || !matchBookStation(si)) return;
        extractFuelMovementsFromInvoice(si, itemsCatalog).forEach((mv) => {
          addOutbound(mv.fuel_type || mv.item_code, Number(mv.liters || 0), mv.fuel_name);
        });
      });
    }

    return Array.from(itemMap.values())
      .map((item) => {
        const openVal = Math.round(item.openVal || item.openQty * item.unitCost);
        const inAgg = inboundByKey.get(item.key) || { qty: 0, val: 0 };
        const inLiters = Number(inAgg.qty.toFixed(2));
        const inVal = Math.round(inAgg.val);
        const outLiters = Number((outboundByKey.get(item.key) || 0).toFixed(2));

        const totalPoolQty = item.openQty + inLiters;
        const avgUnitCost = totalPoolQty > 0 ? Math.round((openVal + inVal) / totalPoolQty) : item.unitCost;
        const outVal = Math.round(outLiters * avgUnitCost);
        const closeQty = Number((item.openQty + inLiters - outLiters).toFixed(2));
        const closeVal = Math.round(openVal + inVal - outVal);

        return {
          code: item.displayCode,
          name: item.name,
          unit: item.unit,
          openQty: Number(item.openQty.toFixed(2)),
          openCost: item.unitCost,
          openVal,
          inQty: inLiters,
          inVal,
          outQty: outLiters,
          outCost: avgUnitCost,
          outVal,
          closeQty,
          closeVal,
        };
      })
      .filter((r) => r.openQty !== 0 || r.inQty !== 0 || r.outQty !== 0 || Boolean(STANDARD_FUELS[toCanonicalKey(r.code)]));
  }, [
    openingBalances,
    systemConfig?.fuelCategories,
    itemsCatalog,
    tankDeliveries,
    purchaseInvoices,
    salesInvoices,
    shiftLogs,
    stations,
    bookDateRange,
    bookStation,
  ]);

  const bookAssetRows = useMemo(() => {
    // Đọc 100% từ bảng TSCĐ (fixedAssets) & CCDC trả trước 242 (prepaidTools) thật trên DB
    const assetRows = (fixedAssets || []).map((fa) => ({
      code: fa.asset_code || fa.code || 'TSCĐ',
      name: fa.asset_name || fa.name || 'Tài sản cố định',
      location: fa.location || fa.station_name || fa.department || 'Toàn công ty',
      originalCost: Number(fa.original_cost ?? fa.originalCost ?? 0),
      periodDepr: Number(fa.monthly_depreciation ?? fa.periodDepr ?? 0),
      remainVal: Number(fa.remaining_value ?? fa.remainVal ?? 0),
      type: 'TSCĐ (211)',
    }));

    const toolRows = (prepaidTools || []).map((pt) => ({
      code: pt.tool_code || pt.code || 'CCDC',
      name: pt.tool_name || pt.name || 'Công cụ dụng cụ',
      location: pt.location || pt.station_name || pt.department || 'Toàn công ty',
      originalCost: Number(pt.original_cost ?? pt.total_cost ?? pt.originalCost ?? 0),
      periodDepr: Number(pt.monthly_allocation ?? pt.periodDepr ?? 0),
      remainVal: Number(pt.remaining_value ?? pt.remainVal ?? 0),
      type: 'CCDC (242)',
    }));

    return [...assetRows, ...toolRows];
  }, [fixedAssets, prepaidTools]);

  const handleExportAllBooksExcel = async () => {
    try {
      const wb = XLSX.utils.book_new();

      // Sheet 1: CDPS (S06-DN)
      const cdpsData = [
        [companyLegalName, '', '', '', '', '', '', ''],
        [`MST: ${companyTaxCode}`, '', '', '', '', '', '', ''],
        ['BẢNG CÂN ĐỐI SỐ PHÁT SINH TÀI KHOẢN (MẪU S06-DN - TT 99/2025/TT-BTC)', '', '', '', '', '', '', ''],
        [`Kỳ báo cáo: ${bookDateRange.label} | Đơn vị: ${bookStation === 'ALL' ? 'Toàn công ty' : bookStation}`, '', '', '', '', '', '', ''],
        ['', '', '', '', '', '', '', ''],
        ['Số TK', 'Tên Tài Khoản', 'Dư Nợ ĐK', 'Dư Có ĐK', 'PS Nợ', 'PS Có', 'Dư Nợ CK', 'Dư Có CK'],
        ...bookCdpsRows.map(r => [r.code, r.name, r.initDebit, r.initCredit, r.periodDebit, r.periodCredit, r.closeDebit, r.closeCredit]),
        ['TỔNG CỘNG', '', bookCdpsTotals.initDebit, bookCdpsTotals.initCredit, bookCdpsTotals.periodDebit, bookCdpsTotals.periodCredit, bookCdpsTotals.closeDebit, bookCdpsTotals.closeCredit]
      ];
      const wsCdps = XLSX.utils.aoa_to_sheet(cdpsData);
      XLSX.utils.book_append_sheet(wb, wsCdps, '1. CĐPS (S06-DN)');

      // Sheet 2: NKC (S03a-DN)
      const nkcData = [
        [companyLegalName, '', '', '', '', '', ''],
        ['SỔ NHẬT KÝ CHUNG (MẪU S03a-DN - TT 99/2025/TT-BTC)', '', '', '', '', '', ''],
        [`Kỳ báo cáo: ${bookDateRange.label}`, '', '', '', '', '', ''],
        ['', '', '', '', '', '', ''],
        ['Ngày ghi sổ', 'Số chứng từ', 'Ngày chứng từ', 'Diễn giải', 'TK Nợ', 'TK Có', 'Số tiền (VNĐ)'],
        ...bookFilteredEntries.map(e => [e.entry_date, e.voucher_no, e.entry_date, e.description, e.debit_account, e.credit_account, e.amount]),
        ['TỔNG CỘNG', '', '', '', '', '', bookFilteredEntries.reduce((s, e) => s + Number(e.amount || 0), 0)]
      ];
      const wsNkc = XLSX.utils.aoa_to_sheet(nkcData);
      XLSX.utils.book_append_sheet(wb, wsNkc, '2. NKC (S03a-DN)');

      // Sheet 3: Sổ Cái (S03b-DN)
      const soCaiData = [
        [companyLegalName, '', '', '', '', ''],
        [`SỔ CÁI TÀI KHOẢN ${selectedBookAccount} (MẪU S03b-DN - TT 99/2025/TT-BTC)`, '', '', '', '', ''],
        [`Kỳ báo cáo: ${bookDateRange.label}`, '', '', '', '', ''],
        ['', '', '', '', '', ''],
        ['Ngày ghi sổ', 'Số chứng từ', 'Diễn giải', 'TK Đối ứng', 'Phát sinh Nợ', 'Phát sinh Có'],
        ...bookSoCaiRows.map(r => [r.date, r.voucher_no, r.description, r.contra, r.debit, r.credit]),
        ['TỔNG CỘNG', '', '', '', bookSoCaiTotals.debit, bookSoCaiTotals.credit]
      ];
      const wsSoCai = XLSX.utils.aoa_to_sheet(soCaiData);
      XLSX.utils.book_append_sheet(wb, wsSoCai, '3. Sổ Cái (S03b-DN)');

      // Sheet 4: Sổ Quỹ & NH (S07-S08)
      const soQuyData = [
        [companyLegalName, '', '', '', '', ''],
        ['SỔ QUỸ TIỀN MẶT & SỔ TIỀN GỬI NGÂN HÀNG (S07-DN & S08-DN)', '', '', '', '', ''],
        [`Kỳ báo cáo: ${bookDateRange.label}`, '', '', '', '', ''],
        ['', '', '', '', '', ''],
        ['Ngày', 'Số chứng từ', 'Diễn giải', 'TK Đối ứng', 'Thu / Báo Có (Nợ)', 'Chi / Báo Nợ (Có)'],
        ...bookCashBankRows.map(r => [r.date, r.voucher_no, r.description, r.contra, r.inAmount, r.outAmount]),
        ['TỔNG CỘNG', '', '', '', bookCashBankTotals.in, bookCashBankTotals.out]
      ];
      const wsSoQuy = XLSX.utils.aoa_to_sheet(soQuyData);
      XLSX.utils.book_append_sheet(wb, wsSoQuy, '4. Sổ Quỹ & NH');

      // Sheet 5: Công Nợ 131-331
      const congNoData = [
        [companyLegalName, '', '', '', '', '', '', ''],
        ['BẢNG TỔNG HỢP CÔNG NỢ PHẢI THU (131) & PHẢI TRẢ (331)', '', '', '', '', '', '', ''],
        [`Kỳ báo cáo: ${bookDateRange.label}`, '', '', '', '', '', '', ''],
        ['', '', '', '', '', '', '', ''],
        ['Mã đối tác', 'Tên khách hàng / Nhà cung cấp', 'Dư Nợ ĐK', 'Dư Có ĐK', 'Phát sinh Nợ', 'Phát sinh Có', 'Dư Nợ CK', 'Dư Có CK'],
        ...bookPartnerSummary.map(p => [p.code, p.name, p.initDebit, p.initCredit, p.psDebit, p.psCredit, p.closeDebit, p.closeCredit])
      ];
      const wsCongNo = XLSX.utils.aoa_to_sheet(congNoData);
      XLSX.utils.book_append_sheet(wb, wsCongNo, '5. Công Nợ 131-331');

      // Sheet 6: NXT Kho (S10-DN)
      const nxtData = [
        [companyLegalName, '', '', '', '', '', '', '', '', '', '', ''],
        ['BÁO CÁO TỔNG HỢP NHẬP XUẤT TỒN KHO HÀNG HÓA (MẪU S10-DN)', '', '', '', '', '', '', '', '', '', '', ''],
        [`Kỳ báo cáo: ${bookDateRange.label}`, '', '', '', '', '', '', '', '', '', '', ''],
        ['', '', '', '', '', '', '', '', '', '', '', ''],
        ['Mã hàng', 'Tên mặt hàng', 'ĐVT', 'Tồn ĐK (Lít/Cái)', 'Tiền ĐK', 'Nhập (Lít/Cái)', 'Tiền Nhập', 'Xuất (Lít/Cái)', 'Tiền Xuất', 'Tồn CK (Lít/Cái)', 'Tiền CK'],
        ...bookInventoryRows.map(i => [i.code, i.name, i.unit, i.openQty, i.openVal, i.inQty, i.inVal, i.outQty, i.outVal, i.closeQty, i.closeVal])
      ];
      const wsNxt = XLSX.utils.aoa_to_sheet(nxtData);
      XLSX.utils.book_append_sheet(wb, wsNxt, '6. NXT Kho (S10-DN)');

      // Sheet 7: TSCD & CCDC (S09-DN & 242)
      const tscdData = [
        [companyLegalName, '', '', '', '', ''],
        ['SỔ TÀI SẢN CỐ ĐỊNH & PHÂN BỔ CHI PHÍ TRẢ TRƯỚC (S09-DN & TK 242)', '', '', '', '', ''],
        [`Kỳ báo cáo: ${bookDateRange.label}`, '', '', '', '', ''],
        ['', '', '', '', '', ''],
        ['Mã tài sản / CCDC', 'Tên tài sản / Thiết bị', 'Nơi sử dụng', 'Nguyên giá', 'Khấu hao / Phân bổ kỳ này', 'Giá trị còn lại'],
        ...bookAssetRows.map(a => [a.code, a.name, a.location, a.originalCost, a.periodDepr, a.remainVal])
      ];
      const wsTscd = XLSX.utils.aoa_to_sheet(tscdData);
      XLSX.utils.book_append_sheet(wb, wsTscd, '7. TSCĐ & CCDC (S09-242)');

      // Sheet 8: Sổ Chi Tiết Tài Khoản Đa Năng (Mẫu S38-DN)
      const s38ExportData = [
        [companyLegalName, '', '', '', '', '', '', ''],
        [`SỔ CHI TIẾT TÀI KHOẢN ${selectedS38Account} (MẪU S38-DN - TT 99/2025/TT-BTC)`, '', '', '', '', '', '', ''],
        [`Kỳ báo cáo: ${bookDateRange.label} | Trạm: ${bookStation === 'ALL' ? 'Toàn công ty' : bookStation} | Đối tượng: ${s38PartnerFilter}`, '', '', '', '', '', '', ''],
        ['', '', '', '', '', '', '', ''],
        ['Ngày ghi sổ', 'Số chứng từ', 'Đối tượng', 'Diễn giải nghiệp vụ', 'TK Đối ứng', 'Phát sinh Nợ', 'Phát sinh Có', 'Số dư lũy kế'],
        ...s38Rows.map(r => [r.date, r.voucher_no, r.partner_name || r.partner_id || '', r.description, r.contra, r.debit, r.credit, r.runningBalance]),
        ['TỔNG CỘNG', '', '', '', '', s38Totals.debit, s38Totals.credit, s38FinalBalance.balance]
      ];
      const exportActorRole = userProfile?.role_code || userProfile?.role;
      if (!canExportReport(exportActorRole, 'GENERAL_LEDGER')) {
        notifyUiError('Phân quyền RBAC chặn: Cửa hàng trưởng / Kinh doanh không được phép xuất Sổ kế toán tổng hợp.');
        return;
      }
      const footerTxt = buildExportFooterText({
        actorName: userProfile?.full_name || userProfile?.name || 'Kế toán viên',
        actorRole: exportActorRole,
      });
      const wsS38 = XLSX.utils.aoa_to_sheet([...s38ExportData, [], [footerTxt]]);
      XLSX.utils.book_append_sheet(wb, wsS38, '8. Sổ Chi Tiết (S38-DN)');

      const cleanMonth = bookDateRange.start.slice(0, 7);
      await exportExcelWithAudit({
        reportType: 'GENERAL_LEDGER',
        reportName: `Sổ kế toán tổng hợp (${bookDateRange.label})`,
        periodLabel: cleanMonth,
        fileName: `SoKeToan_HaSonPetro_${cleanMonth}.xlsx`,
        actor: userProfile,
        skipDownload: true,
      });
      XLSX.writeFile(wb, `SoKeToan_HaSonPetro_${cleanMonth}.xlsx`);
    } catch (err) {
      console.error('Lỗi xuất Excel sổ kế toán:', err);
      notifyUiError('Có lỗi xảy ra khi tạo file Excel: ' + err.message);
    }
  };

  const handlePrintBook = () => {
    setIsBookPrintMode(true);
    setTimeout(() => {
      window.print();
      setIsBookPrintMode(false);
    }, 400);
  };

  // Ngưỡng thanh toán không dùng tiền mặt từ hệ thống (mặc định 5.000.000đ từ 01/07/2025)
  const nonCashThreshold = Number(systemConfig?.accountingTax?.nonCashPaymentThreshold || 5000000);

  const partnerDisplayById = useMemo(() => {
    const m = new Map();
    (Array.isArray(partners) ? partners : []).forEach((p) => {
      if (!p?.id) return;
      const label = p.partner_name || p.name || p.partner_code || String(p.id);
      m.set(String(p.id), p.partner_code ? `[${p.partner_code}] ${label}` : label);
    });
    (Array.isArray(creditCustomers) ? creditCustomers : []).forEach((c) => {
      if (!c?.id || m.has(String(c.id))) return;
      const label = c.company_name || c.customer_name || c.customer_code || String(c.id);
      m.set(String(c.id), c.customer_code ? `[${c.customer_code}] ${label}` : label);
    });
    return m;
  }, [partners, creditCustomers]);

  const resolveEntryPartnerLabel = useCallback(
    (e) => {
      if (e?.partner_name) return e.partner_name;
      if (e?.partner_id && partnerDisplayById.has(String(e.partner_id))) {
        return partnerDisplayById.get(String(e.partner_id));
      }
      return e?.partner_id ? String(e.partner_id) : '';
    },
    [partnerDisplayById]
  );

  // Danh sách đối tượng có phát sinh cho tài khoản S38 đã chọn
  const s38AvailablePartners = useMemo(() => {
    const targetAcc = normalizeAccountForCdps(selectedS38Account);
    const set = new Set();
    postedJournalEntries.forEach((e) => {
      if (
        normalizeAccountForCdps(e.debit_account) === targetAcc ||
        normalizeAccountForCdps(e.credit_account) === targetAcc
      ) {
        const label = resolveEntryPartnerLabel(e);
        if (label) set.add(label);
      }
    });
    return Array.from(set).sort();
  }, [postedJournalEntries, selectedS38Account, resolveEntryPartnerLabel]);

  // Số dư đầu kỳ cho Sổ Chi Tiết S38 (khớp 100% với CĐPS, đã cộng dồn priorEntries trước kỳ)
  const s38InitialBalance = useMemo(() => {
    const targetAcc = normalizeAccountForCdps(selectedS38Account);
    const cdpsRow = bookCdpsRows.find((r) => r.code === targetAcc);
    const d = Number(cdpsRow?.initDebit || 0);
    const c = Number(cdpsRow?.initCredit || 0);
    const isDebitSide = d !== c ? d >= c : ['1', '2', '6', '8'].some((prefix) => targetAcc.startsWith(prefix));
    const balance = isDebitSide ? Math.max(0, d - c) : Math.max(0, c - d);
    return { debit: d, credit: c, balance, isDebitSide };
  }, [bookCdpsRows, selectedS38Account]);

  // Các dòng nghiệp vụ phát sinh của Sổ S38-DN
  const s38Rows = useMemo(() => {
    const targetAcc = normalizeAccountForCdps(selectedS38Account);
    const isDebitNormal = ['1', '2', '6', '8'].some((prefix) => targetAcc.startsWith(prefix));

    const filtered = bookFilteredEntries.filter((e) => {
      if (s38PartnerFilter !== 'ALL') {
        const p = resolveEntryPartnerLabel(e);
        if (p !== s38PartnerFilter) return false;
      }
      return (
        normalizeAccountForCdps(e.debit_account) === targetAcc ||
        normalizeAccountForCdps(e.credit_account) === targetAcc
      );
    });

    let currentBalance = s38InitialBalance.balance;

    return filtered.map((e) => {
      const isDebit = normalizeAccountForCdps(e.debit_account) === targetAcc;
      const psDebit = isDebit ? Number(e.amount || 0) : 0;
      const psCredit = !isDebit ? Number(e.amount || 0) : 0;
      const contra = isDebit ? e.credit_account : e.debit_account;

      if (isDebitNormal) {
        currentBalance += psDebit - psCredit;
      } else {
        currentBalance += psCredit - psDebit;
      }

      const resolvedPartner = resolveEntryPartnerLabel(e);
      return {
        id: e.id,
        date: e.entry_date,
        voucher_no: e.voucher_no,
        partner_name: resolvedPartner,
        partner_id: e.partner_id,
        description: e.description,
        contra,
        debit: psDebit,
        credit: psCredit,
        runningBalance: currentBalance,
        is_b4: Boolean(e.tax_non_deductible || e.is_tax_valid === false),
      };
    });
  }, [bookFilteredEntries, selectedS38Account, s38PartnerFilter, s38InitialBalance, resolveEntryPartnerLabel]);

  // Tổng cộng phát sinh S38
  const s38Totals = useMemo(() => {
    const debit = s38Rows.reduce((s, r) => s + r.debit, 0);
    const credit = s38Rows.reduce((s, r) => s + r.credit, 0);
    return { debit, credit };
  }, [s38Rows]);

  // Số dư cuối kỳ S38
  const s38FinalBalance = useMemo(() => {
    const isDebitSide = s38InitialBalance.isDebitSide;
    const lastRow = s38Rows[s38Rows.length - 1];
    const balance = lastRow ? lastRow.runningBalance : s38InitialBalance.balance;
    return { balance: Math.max(0, balance), isDebitSide };
  }, [s38Rows, s38InitialBalance]);

  // Đối chiếu nhanh Vốn điều lệ 4111 vs Vay 341
  const s38CharterCapitalContributed = useMemo(() => {
    const openList = extractOpeningAccountsList(openingBalances);
    const initCredit = openList
      .filter((o) => normalizeAccountForCdps(o.account_code || o.accountCode || o.code) === '4111')
      .reduce((s, o) => s + Number(o.opening_credit ?? o.creditOpening ?? 0), 0);
    const psCredit4111 = (allJournalEntries || [])
      .filter((e) => normalizeAccountForCdps(e.credit_account) === '4111')
      .reduce((s, e) => s + Number(e.amount || 0), 0);
    return initCredit + psCredit4111;
  }, [openingBalances, allJournalEntries]);

  const s38LoanBalance341 = useMemo(() => {
    const openList = extractOpeningAccountsList(openingBalances);
    const initCredit = openList
      .filter((o) => normalizeAccountForCdps(o.account_code || o.accountCode || o.code) === '3411')
      .reduce((s, o) => s + Number(o.opening_credit ?? o.creditOpening ?? 0), 0);
    const psCredit = (allJournalEntries || []).filter((e) => normalizeAccountForCdps(e.credit_account) === '3411').reduce((s, e) => s + Number(e.amount || 0), 0);
    const psDebit = (allJournalEntries || []).filter((e) => normalizeAccountForCdps(e.debit_account) === '3411').reduce((s, e) => s + Number(e.amount || 0), 0);
    return Math.max(0, initCredit + psCredit - psDebit);
  }, [openingBalances, allJournalEntries]);

  // Bộ lọc danh sách Hóa đơn Mua vào
  const filteredPurchaseInvoices = useMemo(() => {
    const list = Array.isArray(purchaseInvoices) ? purchaseInvoices : [];
    return list.filter((inv) => {
      if (pinvMonth && !(inv.invoice_date || '').startsWith(pinvMonth)) return false;
      if (pinvStation !== 'ALL' && inv.station_code !== pinvStation && inv.station_id !== pinvStation) return false;
      if (pinvExpenseType !== 'ALL' && inv.expense_type !== pinvExpenseType) return false;
      if (pinvPaymentStatus !== 'ALL' && inv.payment_status !== pinvPaymentStatus) return false;
      if (pinvSearch) {
        const q = pinvSearch.toLowerCase();
        const seller = (inv.seller_name || '').toLowerCase();
        const taxCode = (inv.seller_tax_code || '').toLowerCase();
        const invNo = (inv.invoice_no || '').toLowerCase();
        const serial = (inv.serial || '').toLowerCase();
        const desc = (inv.description || '').toLowerCase();
        if (!seller.includes(q) && !taxCode.includes(q) && !invNo.includes(q) && !serial.includes(q) && !desc.includes(q)) {
          return false;
        }
      }
      return true;
    }).sort((a, b) => (b.invoice_date || '').localeCompare(a.invoice_date || ''));
  }, [purchaseInvoices, pinvMonth, pinvStation, pinvExpenseType, pinvPaymentStatus, pinvSearch]);

  // Hóa đơn đã đồng bộ từ Cổng Thuế (gdt_invoices) nhưng CHƯA hạch toán vào sổ mua/bán
  const pendingGdtPurchaseInPeriod = useMemo(() => {
    return (Array.isArray(gdtInvoices) ? gdtInvoices : []).filter((inv) => {
      const dir = String(inv.direction || '').toUpperCase();
      if (dir !== 'IN' && dir !== 'INBOUND') return false;
      const st = String(inv.accounting_status || '').toUpperCase();
      if (st === 'POSTED' || st === 'MATCHED_M16' || st === 'IGNORED') return false;
      if (pinvMonth && !String(inv.invoice_date || '').startsWith(pinvMonth)) return false;
      return true;
    });
  }, [gdtInvoices, pinvMonth]);

  const pendingGdtSalesInRange = useMemo(() => {
    return (Array.isArray(gdtInvoices) ? gdtInvoices : []).filter((inv) => {
      const dir = String(inv.direction || '').toUpperCase();
      if (dir !== 'OUT' && dir !== 'OUTBOUND') return false;
      const st = String(inv.accounting_status || '').toUpperCase();
      if (st === 'POSTED' || st === 'MATCHED_M16' || st === 'IGNORED') return false;
      const d = String(inv.invoice_date || '').slice(0, 10);
      if (minvoiceFromDate && d && d < minvoiceFromDate) return false;
      if (minvoiceToDate && d && d > minvoiceToDate) return false;
      return true;
    });
  }, [gdtInvoices, minvoiceFromDate, minvoiceToDate]);

  const availableSalesSerials = useMemo(() => {
    const map = new Map();
    (systemConfig?.mInvoiceConfig?.serialMappings || []).forEach((s) => {
      if (s?.serial) map.set(s.serial, { serial: s.serial, status: s.status || 'ACTIVE_EGAS' });
    });
    (Array.isArray(salesInvoices) ? salesInvoices : []).forEach((inv) => {
      const ser = String(inv.serial || inv.invoice_serial || '').trim();
      if (ser && !map.has(ser)) map.set(ser, { serial: ser, status: 'ACTIVE_EGAS' });
    });
    return Array.from(map.values());
  }, [systemConfig, salesInvoices]);

  // Tổng hợp số liệu Hóa đơn Mua vào
  const pinvTotals = useMemo(() => {
    const sumPreTax = filteredPurchaseInvoices.reduce((s, i) => s + Number(i.pre_tax_amount || 0), 0);
    const sumVat = filteredPurchaseInvoices.reduce((s, i) => s + Number(i.vat_amount || 0), 0);
    const sumDeductibleVat = filteredPurchaseInvoices
      .filter((i) => i.vat_deductible !== false)
      .reduce((s, i) => s + Number(i.vat_amount || 0), 0);
    const sumTotal = filteredPurchaseInvoices.reduce((s, i) => s + Number(i.total_amount || 0), 0);
    return { sumPreTax, sumVat, sumDeductibleVat, sumTotal };
  }, [filteredPurchaseInvoices]);

  // Danh sách hóa đơn tiền mặt >= 5tr trong kỳ tháng đang xem
  const pinvCashOverThresholdList = useMemo(() => {
    return filteredPurchaseInvoices.filter((inv) => {
      const isCash = inv.payment_status === 'PAID_CASH_VP' || inv.payment_status === 'PAID_CASH_STATION';
      return isCash && Number(inv.total_amount || 0) >= nonCashThreshold;
    });
  }, [filteredPurchaseInvoices, nonCashThreshold]);

  // Handler mở Modal Nhập / Chỉnh sửa Hóa đơn Đầu vào
  const handleOpenPinvModal = (pinv = null) => {
    if (pinv) {
      setEditingPinv(pinv);
      setPinvForm({
        serial: pinv.serial || '',
        invoice_no: pinv.invoice_no || '',
        invoice_date: pinv.invoice_date || getTodayVN(),
        station_id: pinv.station_id || 'ALL',
        station_code: pinv.station_code || 'VP',
        seller_name: pinv.seller_name || '',
        seller_tax_code: pinv.seller_tax_code || '',
        seller_address: pinv.seller_address || '',
        expense_type: pinv.expense_type || 'OPERATING_641',
        debit_account: pinv.debit_account || '641',
        description: pinv.description || '',
        pre_tax_amount: Number(pinv.pre_tax_amount || 0),
        vat_rate: Number(pinv.vat_rate !== undefined ? pinv.vat_rate : 10),
        vat_amount: Number(pinv.vat_amount || 0),
        total_amount: Number(pinv.total_amount || 0),
        payment_status: pinv.payment_status || 'UNPAID_331',
        payment_account: pinv.payment_account || '331',
        vat_deductible: pinv.vat_deductible !== undefined ? Boolean(pinv.vat_deductible) : true,
        tax_non_deductible_b4: Boolean(pinv.tax_non_deductible_b4),
      });
    } else {
      setEditingPinv(null);
      setPinvForm({
        serial: '1C26TPL',
        invoice_no: '',
        invoice_date: getTodayVN(),
        station_id: 'ALL',
        station_code: 'VP',
        seller_name: '',
        seller_tax_code: '',
        seller_address: '',
        expense_type: 'OPERATING_641',
        debit_account: '641',
        description: '',
        pre_tax_amount: 0,
        vat_rate: 10,
        vat_amount: 0,
        total_amount: 0,
        payment_status: 'UNPAID_331',
        payment_account: '331',
        vat_deductible: true,
        tax_non_deductible_b4: false,
      });
    }
    setShowPinvModal(true);
  };

  // Handler lưu Hóa đơn Đầu vào
  const handleSavePinvForm = async () => {
    if (!pinvForm.serial || !pinvForm.invoice_no || !pinvForm.seller_tax_code) {
      notifyUiError('Vui lòng điền đầy đủ Ký hiệu, Số hóa đơn và Mã số thuế người bán.');
      return;
    }

    try {
      if (editingPinv) {
        const res = await updatePurchaseInvoice(editingPinv.id, pinvForm, userProfile);
        if (res?.success) {
          setPinvActionBanner(`Đã cập nhật thành công hóa đơn ${pinvForm.serial}/${pinvForm.invoice_no}.`);
          setShowPinvModal(false);
        } else {
          notifyUiError(res?.message || 'Có lỗi khi cập nhật hóa đơn.');
        }
      } else {
        const res = await addPurchaseInvoice(pinvForm, userProfile);
        if (res?.success) {
          setPinvActionBanner(`Đã thêm mới thành công hóa đơn ${pinvForm.serial}/${pinvForm.invoice_no}.`);
          setShowPinvModal(false);
        } else {
          notifyUiError(res?.message || 'Có lỗi khi thêm hóa đơn.');
        }
      }
    } catch (err) {
      notifyUiError(err?.message || 'Lỗi lưu hóa đơn đầu vào.');
    }
  };

  // Handler Xóa Hóa đơn
  const handleDeletePinv = (id) => {
    setConfirmDialog({
      title: 'Xác nhận xóa hóa đơn mua vào',
      message: 'Xác nhận xóa hóa đơn mua vào này khỏi danh sách bản nháp? Thao tác sẽ được ghi nhận vào Audit Log.',
      tone: 'danger',
      confirmLabel: 'Xóa hóa đơn',
      onConfirm: async () => {
        setConfirmDialog(null);
        try {
          const res = await deletePurchaseInvoice(id, 'Xóa bởi kế toán viên', userProfile);
          if (res?.success) {
            setPinvActionBanner('Đã xóa thành công hóa đơn mua vào.');
          } else {
            notifyUiError(res?.message || 'Không thể xóa hóa đơn.');
          }
        } catch (err) {
          notifyUiError(err?.message || 'Không thể xóa hóa đơn.');
        }
      },
    });
  };

  // Handler Ghi sổ TT99
  const handlePostPinv = async (id) => {
    const res = await postPurchaseInvoiceToLedger(id, userProfile);
    if (res?.success) {
      setPinvActionBanner(`Ghi sổ TT99 thành công. Đã cấp số chứng từ ${res.voucherNo} và lưu vào Kho.`);
    } else {
      notifyUiError(res?.message || 'Ghi sổ thất bại.');
    }
  };

  // Handler Xác nhận Mở khóa Hóa đơn
  const handleConfirmUnlockPinv = async () => {
    if (!unlockPinvReason.trim()) {
      notifyUiError('Vui lòng nhập lý do mở khóa hóa đơn để lưu vết kiểm toán.');
      return;
    }
    const res = await unlockPurchaseInvoice(unlockingPinvId, unlockPinvReason, userProfile);
    if (res?.success) {
      setPinvActionBanner('Đã mở khóa hóa đơn thành công. Trạng thái chuyển về Dự thảo.');
      setShowUnlockPinvModal(false);
    } else {
      notifyUiError(res?.message || 'Mở khóa thất bại.');
    }
  };

  // Handler Import nhiều file XML cùng lúc chuẩn Tổng Cục Thuế
  const handleMultiXmlUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    let successCount = 0;
    let skippedCount = 0;
    const skippedDetails = [];

    for (const file of files) {
      try {
        const text = await file.text();
        const parsed = parseSupplierFuelXmlInvoice(text, file.name);
        if (parsed.valid === false || parsed.success === false) {
          skippedCount++;
          skippedDetails.push(`${file.name}: ${parsed.validationError || parsed.error || 'Sai lệch tổng tiền XML > 1đ'}`);
          continue;
        }

        const serial = parsed.invoice_serial || parsed.serial || parsed.invoiceSerial || '1C26TPL';
        const invoiceNo = parsed.invoice_no || parsed.invoiceNo || '';
        const invoiceDate = parsed.invoice_date || parsed.invoiceDate || getTodayVN();

        const sellerName = parsed.seller_name || parsed.sellerName || 'Nhà cung cấp XML';
        const sellerTaxCode = parsed.seller_tax_code || parsed.sellerTaxCode || '';
        const sellerAddress = parsed.seller_address || parsed.sellerAddress || '';

        const isFuel = Boolean(parsed.is_fuel ?? parsed.isFuelInvoice);
        const sumAllLinesPreTax = (parsed.lines || [...(parsed.fuelLines || []), ...(parsed.otherLines || [])])
          .reduce((s, l) => s + Number(l.pre_tax_amount ?? l.preTaxAmount ?? 0), 0);
        const preTax = isFuel
          ? Number(parsed.pre_tax_inventory_1561 ?? parsed.totalInventoryCost1561 ?? parsed.totalPreTax ?? 0)
          : Number(parsed.totalPreTax ?? (sumAllLinesPreTax || parsed.lines?.[0]?.pre_tax_amount || parsed.lines?.[0]?.preTaxAmount || 0));
        const vatAmount = Number(parsed.vat_amount_1331 ?? parsed.vatAmount1331 ?? parsed.totalVat ?? 0);
        const totalAmount = Number(parsed.total_payable_331 ?? parsed.totalPayable331 ?? (preTax + vatAmount));
        const vatRate = preTax > 0 ? Math.round((vatAmount / preTax) * 100) : 10;

        const allLines = parsed.lines || [...(parsed.fuelLines || []), ...(parsed.otherLines || [])];
        const mainLine = allLines[0];
        const itemDesc = mainLine?.item_name || mainLine?.name || (isFuel ? 'Xăng dầu đầu mối' : `Hàng hóa mua vào theo HĐ ${serial}/${invoiceNo}`);
        const totalQty = parsed.total_quantity || parsed.totalFuelLiters || Number(mainLine?.quantity || 0);

        if (!sellerTaxCode || !invoiceNo) {
          skippedCount++;
          skippedDetails.push(`${file.name}: Không đọc được MST hoặc Số HĐ`);
          continue;
        }

        const isAdjustmentDecrease = Boolean(parsed.is_adjustment_decrease ?? parsed.isAdjustmentDecrease);
        const contextStr = `${file.name} ${itemDesc} ${parsed.buyerAddress || ''} ${parsed.buyerName || ''}`.toUpperCase();
        const isCh02 = contextStr.includes('CH02') || contextStr.includes('THIÊN AN') || contextStr.includes('THIEN AN');
        const isCh01 = !isCh02 && (contextStr.includes('CH01') || contextStr.includes('TÔ KÝ') || contextStr.includes('TO KY'));
        const isFreight1562 = contextStr.includes('CƯỚC') || contextStr.includes('CUOC') || contextStr.includes('1562') || contextStr.includes('VẬN CHUYỂN');
        const isLube1561 = contextStr.includes('NHỚT') || contextStr.includes('NHOT') || contextStr.includes('CASTROL');
        const isOffice642 = contextStr.includes('VĂN PHÒNG') || contextStr.includes('VAN PHONG') || contextStr.includes('PHẦN MỀM') || contextStr.includes('PHAN MEM') || contextStr.includes('THUEVP');

        const detectedStationCode = isCh02 ? 'HSP-CH02' : isCh01 ? 'HSP-CH01' : (isOffice642 ? 'VP' : 'HSP-CH01');
        const detectedStationId = isCh02 ? 2 : isCh01 ? 1 : (isOffice642 ? 'ALL' : 1);

        let expenseType = 'OPERATING_641';
        let debitAcc = '641';
        if (isFuel) {
          expenseType = 'FUEL_INVENTORY';
          debitAcc = '1561';
        } else if (isFreight1562) {
          expenseType = 'FREIGHT_1562';
          debitAcc = '1562';
        } else if (isLube1561) {
          expenseType = 'FUEL_INVENTORY';
          debitAcc = '1561';
        } else if (isOffice642) {
          expenseType = 'ADMIN_642';
          debitAcc = '642';
        }

        const invPayload = {
          serial,
          invoice_no: invoiceNo,
          invoice_date: invoiceDate,
          station_id: detectedStationId,
          station_code: detectedStationCode,
          seller_name: sellerName,
          seller_tax_code: sellerTaxCode,
          seller_address: sellerAddress,
          expense_type: expenseType,
          debit_account: debitAcc,
          description: isAdjustmentDecrease ? `[Điều chỉnh giảm] ${parsed.adjustment_reason || itemDesc}` : itemDesc,
          pre_tax_amount: preTax,
          vat_rate: isNaN(vatRate) ? 10 : vatRate,
          vat_amount: vatAmount,
          total_amount: totalAmount,
          payment_status: 'UNPAID_331',
          payment_account: '331',
          vat_deductible: true,
          tax_non_deductible_b4: false,
          attached_xml_name: file.name,
          is_adjustment_decrease: isAdjustmentDecrease,
          total_bvmt: parsed.total_bvmt || parsed.totalBvmt || 0,
          autoPost: true,
        };

        if (isFuel && typeof importFuelPurchaseXml === 'function' && !isAdjustmentDecrease) {
          const syncRes = await importFuelPurchaseXml({
            invoice: {
              ...invPayload,
              goods_name: itemDesc,
              quantity_liters: totalQty || Math.round(preTax / 20000),
              liters: totalQty || Math.round(preTax / 20000),
              pre_tax_amount: preTax,
              vat_amount: vatAmount,
              total_amount: totalAmount,
            },
            stationId: detectedStationId === 'ALL' ? 1 : detectedStationId,
            tankId: null,
            paymentMethod: 'UNPAID_331',
          }, userProfile);
          if (syncRes?.success) {
            successCount++;
          } else {
            skippedCount++;
            skippedDetails.push(`${file.name}: ${syncRes?.message || 'Không thể đồng bộ'}`);
          }
        } else {
          const res = addPurchaseInvoice(invPayload, userProfile);
          if (res?.success) {
            successCount++;
          } else {
            skippedCount++;
            skippedDetails.push(`${file.name}: ${res?.message || 'Hóa đơn đã tồn tại'}`);
          }
        }
      } catch (err) {
        console.error('Lỗi đọc XML file:', file.name, err);
        skippedCount++;
        skippedDetails.push(`${file.name}: ${err.message || 'Lỗi cú pháp XML'}`);
      }
    }

    if (successCount > 0 && skippedCount === 0) {
      setPinvActionBanner(`✓ Đã import thành công ${successCount} hóa đơn XML mua vào!`);
    } else if (successCount > 0 && skippedCount > 0) {
      setPinvActionBanner(`✓ Đã import thành công ${successCount} hóa đơn XML. (${skippedCount} file bỏ qua: ${skippedDetails.slice(0, 2).join('; ')})`);
    } else {
      setPinvActionBanner(`⚠️ Không có hóa đơn nào được import (${skippedCount} file bỏ qua: ${skippedDetails.slice(0, 2).join('; ')})`);
    }
    e.target.value = '';
  };

  return (
    <div className="space-y-4">
      {/* CSS Chuyên Dụng Khi In Sổ Kế Toán & Đóng Quyển A4 */}
      <style>{`
        @page {
          size: A4 portrait;
          margin: 15mm 15mm 15mm 20mm;
        }
        @media print {
          body {
            visibility: hidden;
            background: #ffffff !important;
          }
          #book-print-container,
          #book-print-container * {
            visibility: visible;
            font-family: 'Times New Roman', Times, 'Tinos', 'Noto Serif', serif !important;
            color: #000000 !important;
            border-color: #000000 !important;
            letter-spacing: 0 !important;
            word-spacing: normal !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          #book-print-container {
            position: absolute;
            left: 0;
            top: 0;
            width: 100%;
            padding: 0 !important;
            margin: 0 !important;
            background: #ffffff !important;
            box-shadow: none !important;
            border: none !important;
          }
          .book-page-break {
            page-break-after: always !important;
            break-after: page !important;
            margin-bottom: 20mm;
          }
          #book-print-container thead {
            display: table-header-group !important;
          }
          #book-print-container tr,
          #book-print-container .signature-block {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
          .no-print {
            display: none !important;
          }
        }
      `}</style>
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <h1 className="text-[22px] leading-[30px] font-bold tracking-[-0.02em] text-[var(--ink)]">
          Sổ sách & Thuế
        </h1>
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

      {/* Các Sub-Tabs chuẩn mực cho Kế toán viên */}
      <div className="flex flex-wrap gap-1.5 bg-[var(--surface)] p-2 rounded-[var(--radius-lg)] border border-[var(--line)]">
        {[
          ...((!userProfile || userProfile.role_code === 'DIRECTOR' || userProfile.role_code === 'ACCOUNTANT')
            ? [{ id: 'GDT_HUB', label: 'Kho HĐĐT (Cổng thuế)', icon: 'ph-cloud-arrow-down' }]
            : []),
          { id: 'TT99_BOOKS', label: 'Sổ kế toán', icon: 'ph-book-bookmark' },
          { id: 'TRIAL_BALANCE', label: 'Cân đối PS', icon: 'ph-scales' },
          { id: 'COGS_BQGQ', label: 'Giá vốn BQGQ', icon: 'ph-calculator' },
          { id: 'OUTPUT_INV', label: 'Bảng kê bán lẻ', icon: 'ph-receipt' },
          { id: 'TAX_VAT', label: 'Thuế GTGT', icon: 'ph-bank' },
          { id: 'TAX_PIT_CIT', label: 'Thuế TNCN/TNDN', icon: 'ph-percent' },
          { id: 'PUMP_INVOICE_AUDIT', label: 'Đối soát vòi bơm', icon: 'ph-arrows-left-right' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveSubTab(tab.id)}
            className={`px-3 h-8 rounded-[var(--radius-sm)] text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
              activeSubTab === tab.id
                ? 'bg-[var(--teal)] text-white'
                : 'text-[var(--ink-2)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)]'
            }`}
          >
            <i className={`ph ${tab.icon}`}></i>
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {/* =====================================================================
          TAB 0: KHO HÓA ĐƠN ĐIỆN TỬ (CỔNG THUẾ TCT 100% WEB & HẠCH TOÁN 1-CHẠM MISA)
         ===================================================================== */}
      {activeSubTab === 'GDT_HUB' && (
        <GdtInvoiceHub defaultDirection="INBOUND" />
      )}

      {/* Bảng đối chiếu trực tiếp từ PostgreSQL (CĐPS + 01/GTGT Nhóm 1–4 loại Nhóm 5 + Đầu ra chống đếm kép + B4) */}
      {isSupabaseMode() && (activeSubTab === 'TRIAL_BALANCE' || activeSubTab === 'TAX_VAT' || activeSubTab === 'TAX_PIT_CIT') && serverTaxSummary && (
        <div className="bg-teal-50/60 border border-teal-200 rounded-[var(--radius-md)] p-4 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-bold text-teal-900 flex items-center gap-1.5">
              <i className="ph ph-database text-sm" />
              Tổng hợp chuẩn PostgreSQL kỳ {taxPeriod} (get_trial_balance_and_tax_summary_rpc)
            </div>
            <span className="text-[11px] text-teal-700 font-semibold">
              {serverTaxLoading ? 'Đang cập nhật...' : `${(serverTaxSummary.trial_balance || []).length} tài khoản trên CĐPS`}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <div className="bg-white rounded-lg border border-teal-100 p-2.5">
              <div className="text-[11px] text-slate-500">01/GTGT Đầu vào (Nhóm 1–4)</div>
              <div className="font-bold text-slate-900 tabular-nums mt-0.5">
                {formatVND(serverTaxSummary.vat_01gtgt?.inbound?.net_amount || 0)} ₫
              </div>
              <div className="text-[10px] text-teal-700">
                VAT khấu trừ (N1,3,4): <strong>{formatVND(serverTaxSummary.vat_01gtgt?.inbound?.deductible_vat || 0)} ₫</strong>
              </div>
            </div>
            <div className="bg-white rounded-lg border border-amber-100 p-2.5">
              <div className="text-[11px] text-slate-500">Loại trừ Nhóm 5 (Không kê khai)</div>
              <div className="font-bold text-amber-800 tabular-nums mt-0.5">
                {serverTaxSummary.vat_01gtgt?.inbound?.excluded_group_5_count || 0} hóa đơn
              </div>
              <div className="text-[10px] text-slate-500">
                Tổng trị giá: {formatVND(serverTaxSummary.vat_01gtgt?.inbound?.excluded_group_5_amount || 0)} ₫
              </div>
            </div>
            <div className="bg-white rounded-lg border border-blue-100 p-2.5">
              <div className="text-[11px] text-slate-500">01/GTGT Đầu ra (Chống đếm kép)</div>
              <div className="font-bold text-blue-900 tabular-nums mt-0.5">
                {formatVND(serverTaxSummary.vat_01gtgt?.outbound?.total_amount || 0)} ₫
              </div>
              <div className="text-[10px] text-blue-700">
                {serverTaxSummary.vat_01gtgt?.outbound?.sales_invoices_count || 0} HĐ B2B + {serverTaxSummary.vat_01gtgt?.outbound?.matched_m16_count || 0} HĐ ghép M16
              </div>
            </div>
            <div className="bg-white rounded-lg border border-rose-100 p-2.5">
              <div className="text-[11px] text-slate-500">Chi phí không được trừ TNDN (B4)</div>
              <div className="font-bold text-rose-700 tabular-nums mt-0.5">
                {formatVND(serverTaxSummary.cit_b4_non_deductible || 0)} ₫
              </div>
              <div className="text-[10px] text-slate-500">Tổng hợp từ voucher_lines POSTED</div>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          TAB 1: BẢNG CÂN ĐỐI SỐ PHÁT SINH (S06-DN) & SỔ CÁI (S03b-DN)
         ===================================================================== */}
      {activeSubTab === 'TRIAL_BALANCE' && (
        <div className="space-y-6">
          <MisaReportParamBar
            title="Tham số Bảng CĐPS (S06-DN)"
            dateFrom={tbDateFrom}
            dateTo={tbDateTo}
            onDateChange={(f, t) => {
              setTbDateFrom(f);
              setTbDateTo(t);
            }}
            stationFilter={tbStationFilter}
            onStationChange={setTbStationFilter}
            stations={stations}
            accountFilter={tbAccountFilter}
            onAccountChange={setTbAccountFilter}
            accounts={effectiveCdpsAccounts}
            onReset={() => {
              setTbDateFrom('2026-01-01');
              setTbDateTo('2026-12-31');
              setTbStationFilter('ALL');
              setTbAccountFilter('');
              setTbHideZero(false);
            }}
            extraRight={
              <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 cursor-pointer select-none px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50">
                <input
                  type="checkbox"
                  checked={tbHideZero}
                  onChange={(e) => setTbHideZero(e.target.checked)}
                  className="accent-teal-700"
                />
                Ẩn TK bằng 0
              </label>
            }
          />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {crossReconciliations.map((rec, idx) => (
              <div key={idx} className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-4 text-xs space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-gray-900">{rec.title}</span>
                  <span
                    className={`px-2 py-0.5 rounded font-bold text-[11px] ${
                      rec.isInfoOnly || Math.abs(rec.diff) < 100
                        ? 'bg-green-100 text-green-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {rec.isInfoOnly
                      ? 'Đang theo dõi'
                      : Math.abs(rec.diff) < 100
                      ? '✓ Khớp 100%'
                      : `Lệch ${formatVND(rec.diff)}đ`}
                  </span>
                </div>
                <div className="flex justify-between text-gray-600">
                  <span>{rec.subLedgerLabel}:</span>
                  <b>{formatVND(rec.subLedgerVal)} ₫</b>
                </div>
                <div className="flex justify-between text-gray-600">
                  <span>{rec.glLabel}:</span>
                  <b>{formatVND(rec.glVal)} ₫</b>
                </div>
              </div>
            ))}
          </div>

          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100">
              <h2 className="text-base font-bold text-gray-900">
                Bảng Cân Đối Số Phát Sinh Tài Khoản (Mẫu số S06-DN - Thông tư 99/2025/TT-BTC)
              </h2>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                    <th className="px-3 py-3">Số TK</th>
                    <th className="px-3 py-3">Tên Tài Khoản (TT 99/2025)</th>
                    <th className="px-3 py-3 text-right">Dư Nợ ĐK</th>
                    <th className="px-3 py-3 text-right">Dư Có ĐK</th>
                    <th className="px-3 py-3 text-right bg-[var(--teal-soft)]">Phát Sinh Nợ</th>
                    <th className="px-3 py-3 text-right bg-[var(--teal-soft)]">Phát Sinh Có</th>
                    <th className="px-3 py-3 text-right bg-green-50/40">Dư Nợ CK</th>
                    <th className="px-3 py-3 text-right bg-green-50/40">Dư Có CK</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {trialBalanceRows.map((r) => (
                    <tr
                      key={r.code}
                      onClick={() => setSelectedLedgerAcc(r.code)}
                      className={`cursor-pointer ${
                        selectedLedgerAcc === r.code ? 'bg-[var(--teal-soft)]/60' : 'hover:bg-gray-50'
                      }`}
                    >
                      <td className="px-3 py-2.5 font-mono font-bold text-[var(--teal)]">{r.code}</td>
                      <td className="px-3 py-2.5 font-medium text-gray-900">{r.name}</td>
                      <td className="px-3 py-2.5 text-right font-mono">{r.initDebit > 0 ? formatVND(r.initDebit) : '-'}</td>
                      <td className="px-3 py-2.5 text-right font-mono">{r.initCredit > 0 ? formatVND(r.initCredit) : '-'}</td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold text-[var(--teal)] bg-[var(--teal-soft)]">
                        {r.periodDebit > 0 ? formatVND(r.periodDebit) : '-'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold text-[var(--teal)] bg-[var(--teal-soft)]">
                        {r.periodCredit > 0 ? formatVND(r.periodCredit) : '-'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-gray-900 bg-green-50/20">
                        {r.closeDebit > 0 ? formatVND(r.closeDebit) : '-'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-gray-900 bg-green-50/20">
                        {r.closeCredit > 0 ? formatVND(r.closeCredit) : '-'}
                      </td>
                    </tr>
                  ))}
                  <tr className="bg-gray-900 text-white font-bold">
                    <td colSpan={2} className="px-3 py-3 ">
                      TỔNG CỘNG BẢNG CÂN ĐỐI PHÁT SINH (CÂN BẰNG NỢ = CÓ)
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-teal-900">{formatVND(trialTotals.initDebit)}</td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-teal-900">{formatVND(trialTotals.initCredit)}</td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-teal-900">{formatVND(trialTotals.periodDebit)}</td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-teal-900">{formatVND(trialTotals.periodCredit)}</td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-teal-900">{formatVND(trialTotals.closeDebit)}</td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-teal-900">{formatVND(trialTotals.closeCredit)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <div className="px-6 py-4 bg-[var(--teal-soft)]/60 border-b border-[var(--teal)]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[var(--teal)]">
                Sổ Cái Chi Tiết Tài Khoản {selectedAccountLedger.accInfo.code} - {selectedAccountLedger.accInfo.name} (Mẫu S03b-DN)
              </h3>
              <select
                value={selectedLedgerAcc}
                onChange={(e) => setSelectedLedgerAcc(e.target.value)}
                className="px-3 py-1.5 bg-white border border-[var(--teal)]/30 rounded-lg text-xs font-bold"
              >
                {TT99_CHART_OF_ACCOUNTS.map((a) => (
                  <option key={a.code} value={a.code}>
                    Xem Sổ Cái TK {a.code} - {a.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                    <th className="px-4 py-2.5">Ngày HT</th>
                    <th className="px-4 py-2.5">Số CT</th>
                    <th className="px-4 py-2.5">Diễn Giải</th>
                    <th className="px-4 py-2.5 text-center">TK Đối Ứng</th>
                    <th className="px-4 py-2.5 text-right">Phát Sinh Nợ</th>
                    <th className="px-4 py-2.5 text-right">Phát Sinh Có</th>
                    <th className="px-4 py-2.5 text-right">Số Dư Lũy Kế</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {selectedAccountLedger.rows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-slate-400">
                        <div className="flex flex-col items-center justify-center gap-2">
                          <i className="ph ph-notebook text-2xl text-slate-300"></i>
                          <span className="font-semibold text-slate-600">Không có phát sinh nào trên tài khoản {selectedLedgerAcc}</span>
                          <span className="text-xs text-slate-400">Chọn tài khoản khác trong danh sách bên trên để tra cứu sổ cái.</span>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    <>
                      {selectedAccountLedger.rows.map((row) => (
                        <tr key={row.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="px-4 py-2.5 font-mono text-slate-600">{row.entry_date}</td>
                          <td className="px-4 py-2.5">
                            <button
                              type="button"
                              onClick={() => setPreviewVoucherNo(row.voucher_no)}
                              className="font-mono font-bold text-teal-700 hover:text-teal-900 hover:underline flex items-center gap-1"
                              title="Click để xem & in chứng từ A4"
                            >
                              <i className="ph ph-file-text text-[11px]"></i>
                              {row.voucher_no}
                            </button>
                          </td>
                          <td className="px-4 py-2.5 text-slate-800 font-medium">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span>{row.description}</span>
                              {(row.tax_non_deductible || row.tax_non_deductible_b4 || row.debit_account === '8118' || row.debit_account === '6358' || row.is_tax_valid === false) && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold inline-flex items-center gap-1">
                                  <i className="ph ph-shield-warning text-[11px]"></i>
                                  B4 - Không trừ TNDN
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-center font-mono font-bold text-slate-700">{row.contraAcc}</td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-mono font-medium text-slate-700">
                            {row.debitAmt > 0 ? `${formatVND(row.debitAmt)} ₫` : '-'}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-mono font-medium text-slate-700">
                            {row.creditAmt > 0 ? `${formatVND(row.creditAmt)} ₫` : '-'}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-slate-900">
                            {formatVND(row.runningBalance)} ₫ ({row.runningSide})
                          </td>
                        </tr>
                      ))}
                      <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                        <td colSpan={4} className="px-4 py-3  tracking-wider text-xs">
                          TỔNG PHÁT SINH SỔ CÁI TK {selectedLedgerAcc} ({selectedAccountLedger.rows.length} DÒNG)
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-bold text-teal-900">
                          {formatVND(selectedAccountLedger.rows.reduce((s, r) => s + Number(r.debitAmt || 0), 0))} ₫
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-bold text-teal-900">
                          {formatVND(selectedAccountLedger.rows.reduce((s, r) => s + Number(r.creditAmt || 0), 0))} ₫
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-bold text-slate-900">
                          {formatVND(selectedAccountLedger.finalBalance)} ₫ ({selectedAccountLedger.finalSide})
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
          TAB 2: CHẠY & CHỐT GIÁ VỐN BÌNH QUÂN GIA QUYỀN (BQGQ) CUỐI THÁNG
         ===================================================================== */}
      {activeSubTab === 'COGS_BQGQ' && (
        <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-gray-100">
            <div>
              <h2 className="text-base font-bold text-gray-900">
                Tính & Chốt Giá Vốn Bình Quân Gia Quyền (BQGQ) Cuối Tháng (TK 1561 &rarr; TK 632)
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="month"
                value={taxPeriod}
                onChange={(e) => setTaxPeriod(e.target.value)}
                className="px-3 py-2 border border-gray-200 rounded-lg text-xs font-bold"
              />
              <button
                onClick={handleRunCogsAdjustment}
                className="px-4 py-2 bg-[var(--teal)] text-white rounded-lg text-xs font-bold hover:bg-[var(--teal)]"
              >
                Chạy Tính Giá Vốn BQGQ & Ghi Sổ
              </button>
            </div>
          </div>

          {cogsResult ? (
            <div className="space-y-4 text-xs">
              <div className="p-4 rounded-[var(--radius-md)] bg-green-50 border border-green-200 text-green-900 font-bold">
                ✓ Đã chốt Giá vốn thực tế BQGQ kỳ {taxPeriod}: Tổng giá vốn thực tế = {formatVND(cogsResult.totalActualFuelCogs)}đ | Giá vốn tạm tính = {formatVND(cogsResult.provisionalCogs)}đ | Bút toán điều chỉnh TK 632/1561 = {formatVND(cogsResult.diffCogs)}đ.
              </div>
              <table className="w-full text-left border-collapse border border-gray-200">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                    <th className="border border-gray-200 p-3">Mặt Hàng Xăng Dầu</th>
                    <th className="border border-gray-200 p-3 text-right">Đơn Giá Vốn BQGQ (đ/L)</th>
                    <th className="border border-gray-200 p-3 text-right">Sản Lượng Xuất Bán (Lít)</th>
                    <th className="border border-gray-200 p-3 text-right">Giá Vốn Thực Tế Kết Chuyển (TK 632)</th>
                  </tr>
                </thead>
                <tbody>
                  {cogsResult.details.map((d) => (
                    <tr key={d.fuel_type} className="hover:bg-slate-50/70 transition-colors">
                      <td className="border border-slate-200 p-3 font-bold text-slate-800">{d.fuel_type}</td>
                      <td className="border border-slate-200 p-3 text-right tabular-nums font-mono font-bold text-teal-700">
                        {formatVND(d.weightedAvgCost)} ₫/L
                      </td>
                      <td className="border border-slate-200 p-3 text-right tabular-nums font-mono font-semibold text-slate-800">
                        {d.soldLiters.toLocaleString('vi-VN')} Lít
                      </td>
                      <td className="border border-slate-200 p-3 text-right tabular-nums font-mono font-bold text-slate-900">
                        {formatVND(d.actualCogs)} ₫
                      </td>
                    </tr>
                  ))}
                  <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                    <td colSpan={2} className="border border-slate-200 p-3  tracking-wider text-xs">
                      TỔNG CỘNG GIÁ VỐN THỰC TẾ (TK 632)
                    </td>
                    <td className="border border-slate-200 p-3 text-right tabular-nums font-bold">
                      {cogsResult.details.reduce((s, d) => s + Number(d.soldLiters || 0), 0).toLocaleString('vi-VN')} Lít
                    </td>
                    <td className="border border-slate-200 p-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                      {formatVND(cogsResult.totalActualFuelCogs)} ₫
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : (
            <div className="p-8 text-center text-xs text-gray-500 bg-gray-50 rounded-[var(--radius-md)] border border-dashed border-gray-200">
              Bấm nút <b>"Chạy Tính Giá Vốn BQGQ & Ghi Sổ"</b> ở góc trên phải để hệ thống tính đơn giá bình quân gia quyền từ các lô xe bồn nhập kho và kết chuyển giá vốn chính xác sang TK 632.
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          TAB 3: QUẢN LÝ HÓA ĐƠN ĐIỆN TỬ ĐẦU RA (NĐ 70/2025/NĐ-CP)
         ===================================================================== */}
      {activeSubTab === 'OUTPUT_INV' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="bg-white p-4 rounded-[var(--radius-md)] border border-gray-100">
              <span className="text-gray-500">Tổng Doanh Thu Chốt Vòi Bơm (Egas)</span>
              <p className="text-lg font-bold text-gray-900 mt-1">
                {formatVND(outputInvoiceReconcile.totalShiftRev)} ₫
              </p>
            </div>
            <div className="bg-white p-4 rounded-[var(--radius-md)] border border-gray-100">
              <span className="text-gray-500">Tổng Doanh Thu Đã Xuất HĐĐT Đầu Ra</span>
              <p className="text-lg font-bold text-[var(--teal)] mt-1">
                {formatVND(outputInvoiceReconcile.totalInvoiced)} ₫
              </p>
            </div>
            <div className="bg-white p-4 rounded-[var(--radius-md)] border border-gray-100">
              <span className="text-gray-500">Chênh Lệch Chưa Xuất Hóa Đơn (NĐ 70/2025)</span>
              <p
                className={`text-lg font-bold mt-1 ${
                  Math.abs(outputInvoiceReconcile.uninvoicedDiff) <= 1000
                    ? 'text-green-700'
                    : 'text-red-600'
                }`}
              >
                {formatVND(outputInvoiceReconcile.uninvoicedDiff)} ₫
              </p>
            </div>
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await addOutputInvoice(outInvForm);
            }}
            className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs"
          >
            <div>
              <label className="block font-semibold text-gray-600 mb-1">Ký hiệu & Số HĐĐT</label>
              <div className="flex gap-1">
                <input
                  type="text"
                  value={outInvForm.invoice_symbol}
                  onChange={(e) => setOutInvForm({ ...outInvForm, invoice_symbol: e.target.value })}
                  className="w-1/2 px-2 py-2 border border-gray-200 rounded-lg font-mono font-bold"
                />
                <input
                  type="text"
                  placeholder="Tự động"
                  value={outInvForm.invoice_number}
                  onChange={(e) => setOutInvForm({ ...outInvForm, invoice_number: e.target.value })}
                  className="w-1/2 px-2 py-2 border border-gray-200 rounded-lg font-mono"
                />
              </div>
            </div>
            <div>
              <label className="block font-semibold text-gray-600 mb-1">Trạm phát hành</label>
              <select
                value={outInvForm.station_code}
                onChange={(e) => setOutInvForm({ ...outInvForm, station_code: e.target.value })}
                className="w-full px-2.5 py-2 border border-gray-200 rounded-lg font-bold"
              >
                {stations.map((s) => (
                  <option key={s.id} value={s.station_code}>
                    {s.station_code}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-gray-600 mb-1">Người mua hàng</label>
              <input
                type="text"
                required
                value={outInvForm.customer_name}
                onChange={(e) => setOutInvForm({ ...outInvForm, customer_name: e.target.value })}
                className="w-full px-2.5 py-2 border border-gray-200 rounded-lg"
              />
            </div>
            <div>
              <label className="block font-semibold text-gray-600 mb-1">Tổng tiền thanh toán</label>
              <CurrencyInput
                required
                value={outInvForm.total_amount}
                onChange={(val) => setOutInvForm({ ...outInvForm, total_amount: val })}
                className="w-full px-2.5 py-2 border border-gray-200 rounded-lg font-bold"
              />
            </div>
            <div className="flex items-end">
              <button type="submit" className="w-full py-2 bg-[var(--teal)] text-white rounded-lg font-bold hover:bg-[var(--teal)]">
                + Xuất HĐĐT Đầu Ra
              </button>
            </div>
          </form>

          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                  <th className="p-3">Ký Hiệu / Số HĐ</th>
                  <th className="p-3">Ngày Lập</th>
                  <th className="p-3">Trạm</th>
                  <th className="p-3">Khách Hàng / Diễn Giải</th>
                  <th className="p-3">Thuế Suất</th>
                  <th className="p-3 text-right">Tổng Tiền Thanh Toán</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {outputInvoices.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-400">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <i className="ph ph-receipt text-2xl text-slate-300"></i>
                        <span className="font-semibold text-slate-600">Chưa có hóa đơn điện tử đầu ra nào trong kỳ</span>
                      </div>
                    </td>
                  </tr>
                ) : (
                  <>
                    {outputInvoices.map((inv) => (
                      <tr key={inv.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="p-3 font-mono font-bold text-teal-700">
                          {inv.invoice_symbol} / {inv.invoice_number}
                        </td>
                        <td className="p-3 font-mono text-slate-600">{inv.invoice_date}</td>
                        <td className="p-3 font-bold text-slate-800">{inv.station_code}</td>
                        <td className="p-3">
                          <div className="font-bold text-slate-900">{inv.customer_name}</div>
                          <div className="text-[11px] text-slate-500">{inv.fuel_summary}</div>
                        </td>
                        <td className="p-3 font-semibold text-amber-800">{inv.vat_status}</td>
                        <td className="p-3 text-right tabular-nums font-bold text-slate-900">
                          {formatVND(inv.total_amount)} ₫
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                      <td colSpan={5} className="p-3  tracking-wider text-xs">
                        TỔNG DOANH SỐ HÓA ĐƠN ĐẦU RA ({outputInvoices.length} HÓA ĐƠN)
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-teal-900 text-sm">
                        {formatVND(outputInvoices.reduce((s, i) => s + Number(i.total_amount || 0), 0))} ₫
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
          TAB 4: ĐỌC HÓA ĐƠN XML ĐẦU VÀO
         ===================================================================== */}
      {activeSubTab === 'XML_INVOICES' && (
        <div className="space-y-6">
          {xmlStatusBanner && (
            <div className="p-3.5 rounded-[var(--radius-md)] bg-green-50 border border-green-200 text-xs font-bold text-green-800">
              {xmlStatusBanner}
            </div>
          )}

          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-gray-100">
              <div>
                <h2 className="text-base font-bold text-gray-900">
                  Import File XML Hóa Đơn Điện Tử Đầu Vào
                </h2>
              </div>
              <label className="px-4 py-2.5 bg-[var(--teal)] text-white rounded-lg text-xs font-bold hover:bg-[var(--teal)] cursor-pointer flex items-center gap-2 shrink-0">
                <i className="ph ph-upload-simple text-base"></i> Chọn File Hóa Đơn (.XML)
                <input type="file" accept=".xml,text/xml" onChange={handleXmlFileUpload} className="hidden" />
              </label>
            </div>

            <form onSubmit={handleSaveXmlInvoice} className="space-y-3 text-xs">
              {/* Ánh xạ mã VTHH từ Danh mục */}
              {itemsCatalog.length > 0 && (
                <div className="bg-teal-50/60 p-2.5 rounded-[var(--radius-md)] border border-teal-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-teal-800">
                    <i className="ph ph-package text-teal-600 text-base"></i>
                    <span>Ánh xạ dòng hàng với Danh mục VTHH & CCDC:</span>
                  </div>
                  <select
                    onChange={(e) => {
                      const item = itemsCatalog.find((i) => i.item_code === e.target.value);
                      if (item) {
                        const suggestedAcc = item.warehouse_account || item.expense_cogs_account || '1561';
                        setXmlForm((prev) => ({
                          ...prev,
                          target_account: suggestedAcc,
                          item_description: item.item_name,
                        }));
                      }
                    }}
                    defaultValue=""
                    className="px-3 py-1.5 bg-white border border-teal-200 rounded-lg text-slate-800 font-semibold focus:outline-none"
                  >
                    <option value="">-- Chọn mã VTHH chuẩn để tự gợi ý TK Nợ --</option>
                    {itemsCatalog.map((it) => (
                      <option key={it.id} value={it.item_code}>
                        [{it.item_code}] {it.item_name} ({it.unit}) &rarr; TK Nợ {it.warehouse_account || it.expense_cogs_account}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Thông tin hóa đơn & nhà cung cấp */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Ký hiệu & Số HĐ *</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      required
                      placeholder="1C26TPL"
                      value={xmlForm.invoice_symbol}
                      onChange={(e) => setXmlForm({ ...xmlForm, invoice_symbol: e.target.value })}
                      className="w-24 px-3 py-2 border border-slate-200 rounded-lg font-mono font-bold  text-slate-800"
                    />
                    <input
                      type="text"
                      required
                      placeholder="Số HĐ (VD: 0012540)"
                      value={xmlForm.invoice_number}
                      onChange={(e) => setXmlForm({ ...xmlForm, invoice_number: e.target.value })}
                      className="flex-1 px-3 py-2 border border-slate-200 rounded-lg font-mono font-bold text-slate-800"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Ngày lập hóa đơn *</label>
                  <input
                    type="date"
                    required
                    value={xmlForm.invoice_date}
                    onChange={(e) => setXmlForm({ ...xmlForm, invoice_date: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg font-medium text-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Nhà cung cấp *</label>
                  <input
                    type="text"
                    required
                    placeholder="Tên đơn vị bán hàng"
                    value={xmlForm.seller_name}
                    onChange={(e) => setXmlForm({ ...xmlForm, seller_name: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg font-semibold text-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Mã số thuế NCC</label>
                  <input
                    type="text"
                    placeholder="MST đơn vị bán"
                    value={xmlForm.seller_tax_code}
                    onChange={(e) => setXmlForm({ ...xmlForm, seller_tax_code: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono text-slate-700"
                  />
                </div>
              </div>

              {/* Dòng hàng, số lượng lít & tài khoản */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <div className="lg:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Tên hàng hóa, dịch vụ mua vào *</label>
                  <input
                    type="text"
                    required
                    placeholder="Tên hàng hóa / dịch vụ"
                    value={xmlForm.item_description}
                    onChange={(e) => setXmlForm({ ...xmlForm, item_description: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg font-semibold text-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    {xmlForm.target_account === '1561' ? 'Tổng số lượng (Lít) *' : 'Số lượng'}
                  </label>
                  <CurrencyInput
                    allowDecimal
                    maxDecimals={3}
                    min={1}
                    required={xmlForm.target_account === '1561'}
                    placeholder="Số lượng"
                    value={xmlForm.liters || 0}
                    onChange={(liters) => {
                      const unitPrice = Number(xmlForm.unit_price || 0);
                      const preTax = unitPrice > 0 ? Math.round(liters * unitPrice) : Number(xmlForm.pre_tax_amount || 0);
                      setXmlForm({
                        ...xmlForm,
                        liters,
                        pre_tax_amount: preTax,
                        total_amount: preTax + Number(xmlForm.vat_amount || 0),
                      });
                    }}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono font-bold text-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Đơn giá (VNĐ/Lít)</label>
                  <CurrencyInput
                    allowDecimal
                    maxDecimals={2}
                    min={0}
                    placeholder="Đơn giá"
                    value={xmlForm.unit_price || 0}
                    onChange={(unitPrice) => {
                      const liters = Number(xmlForm.liters || 0);
                      const preTax = liters > 0 ? Math.round(liters * unitPrice) : Number(xmlForm.pre_tax_amount || 0);
                      setXmlForm({
                        ...xmlForm,
                        unit_price: unitPrice,
                        pre_tax_amount: preTax,
                        total_amount: preTax + Number(xmlForm.vat_amount || 0),
                      });
                    }}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono font-bold text-slate-800"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Tài khoản Nợ định khoản *</label>
                  <select
                    value={xmlForm.target_account}
                    onChange={(e) => {
                      const acc = e.target.value;
                      setXmlForm({
                        ...xmlForm,
                        target_account: acc,
                        allocations:
                          acc === '1561' && (!xmlForm.allocations || xmlForm.allocations.length === 0)
                            ? [{ id: Date.now(), station_id: 1, tank_id: 'barem-ch01-b3', liters: xmlForm.liters || 15000 }]
                            : xmlForm.allocations,
                      });
                    }}
                    className="w-full px-3 py-2 border border-[var(--teal)]/30 bg-[var(--teal-soft)]/40 rounded-lg font-bold font-mono text-[var(--teal)]"
                  >
                    <option value="1561">Nợ 1561 - Hàng hóa Xăng Dầu</option>
                    <option value="1562">Nợ 1562 - Hàng hóa Dầu Nhớt</option>
                    <option value="152">Nợ 152 - Vật tư phụ trạm & trụ bơm</option>
                    <option value="153">Nợ 153 - CCDC chờ phân bổ</option>
                    <option value="242">Nợ 242 - CP trả trước / CCDC PB</option>
                    <option value="641">Nợ 641 - Chi phí bán hàng tại trạm</option>
                    <option value="642">Nợ 642 - Chi phí QLDN khối VP</option>
                  </select>
                </div>
              </div>

              {/* Thành tiền & Thuế */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 p-3 rounded-[var(--radius-md)] border border-slate-200/80">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Tiền trước thuế (VNĐ) *</label>
                  <CurrencyInput
                    required
                    value={xmlForm.pre_tax_amount}
                    onChange={(val) => {
                      setXmlForm({
                        ...xmlForm,
                        pre_tax_amount: val,
                        total_amount: val + Number(xmlForm.vat_amount || 0),
                      });
                    }}
                    className="w-full px-3 py-2 border border-slate-200 bg-white rounded-lg font-bold font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Tiền thuế GTGT 1331 (VNĐ)</label>
                  <CurrencyInput
                    value={xmlForm.vat_amount}
                    onChange={(vAmt) => {
                      setXmlForm({
                        ...xmlForm,
                        vat_amount: vAmt,
                        total_amount: Number(xmlForm.pre_tax_amount || 0) + vAmt,
                      });
                    }}
                    className="w-full px-3 py-2 border border-slate-200 bg-white rounded-lg font-bold font-mono text-teal-800"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Tổng thanh toán Có 331 (VNĐ)</label>
                  <CurrencyInput
                    value={xmlForm.total_amount}
                    readOnly
                    className="w-full px-3 py-2 border border-slate-200 bg-slate-100 rounded-lg font-bold font-mono text-slate-900"
                  />
                </div>
              </div>

              {/* KHỐI PHÂN BỔ NHẬP VỀ TRẠM / BỒN CHỨA KHI LÀ HÀNG HÓA XĂNG DẦU (1561) */}
              {xmlForm.target_account === '1561' && (
                <div className="p-4 bg-teal-50/40 rounded-[var(--radius-lg)] border border-teal-100 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-teal-100">
                    <div className="flex items-center gap-2">
                      <span className="p-1.5 bg-teal-100 rounded-lg text-teal-800">
                        <i className="ph ph-gas-pump text-base"></i>
                      </span>
                      <div>
                        <h4 className="font-bold text-teal-950 text-xs sm:text-sm">
                          Phân bổ Nhập về Trạm & Bồn Chứa Xăng Dầu
                        </h4>
                        <p className="text-[11px] text-teal-700">
                          Chia lượng xăng dầu trên hóa đơn điện tử về các bồn chứa để tự động tính Tồn sổ sách và Barem hao hụt.
                        </p>
                      </div>
                    </div>

                    {/* Bộ đếm kiểm tra tức thì */}
                    <div className="flex items-center gap-2">
                      <span className="font-mono tabular-nums text-xs font-bold text-slate-700 bg-white px-2.5 py-1 rounded-lg border border-slate-200">
                        Đã phân bổ:{' '}
                        <b
                          className={
                            totalAllocatedLiters === Number(xmlForm.liters || 0)
                              ? 'text-emerald-700 font-black'
                              : 'text-amber-700 font-black'
                          }
                        >
                          {formatNum(totalAllocatedLiters)} L
                        </b>{' '}
                        / {formatNum(xmlForm.liters)} L
                      </span>
                      {totalAllocatedLiters === Number(xmlForm.liters || 0) ? (
                        <span className="px-2.5 py-1 rounded-[var(--radius-sm)] text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300 flex items-center gap-1">
                          <i className="ph ph-check"></i> Khớp 100% hóa đơn
                        </span>
                      ) : (
                        <span className="px-2.5 py-1 rounded-[var(--radius-sm)] text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-300 flex items-center gap-1">
                          <i className="ph ph-warning"></i>{' '}
                          {totalAllocatedLiters > Number(xmlForm.liters || 0)
                            ? `Thừa ${formatNum(totalAllocatedLiters - Number(xmlForm.liters || 0))} L`
                            : `Thiếu ${formatNum(Number(xmlForm.liters || 0) - totalAllocatedLiters)} L`}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Danh sách các dòng phân bổ bồn */}
                  <div className="space-y-2.5">
                    {(xmlForm.allocations || []).map((alloc, idx) => {
                      return (
                        <div
                          key={alloc.id || idx}
                          className="flex flex-col sm:flex-row sm:items-center gap-2.5 p-3 bg-white rounded-[var(--radius-md)] border border-teal-100"
                        >
                          <span className="text-xs font-bold text-teal-800 bg-teal-50 px-2 py-1 rounded-md w-8 text-center shrink-0">
                            #{idx + 1}
                          </span>
                          <div className="flex-1">
                            <label className="text-[11px] text-slate-500 font-medium block mb-1">
                              Trạm tiếp nhận & Bồn chứa:
                            </label>
                            <select
                              value={alloc.tank_id}
                              onChange={(e) => {
                                const tId = e.target.value;
                                const chosen = tankBaremTables.find((b) => String(b.id) === String(tId));
                                const stId = chosen?.station_id ?? '';
                                const nextAlloc = [...xmlForm.allocations];
                                nextAlloc[idx] = { ...nextAlloc[idx], tank_id: tId, station_id: stId };
                                setXmlForm({ ...xmlForm, allocations: nextAlloc });
                              }}
                              className="w-full min-h-[44px] px-3 py-2 border border-slate-200 rounded-lg text-xs font-semibold text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
                            >
                              {tankBaremTables.map((t) => (
                                <option key={t.id} value={t.id}>
                                  [{t.station_code}] {t.tank_name} (Sức chứa: {formatNum(t.max_capacity)} L)
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="w-full sm:w-56">
                            <label className="text-[11px] text-slate-500 font-medium block mb-1">
                              Số lít phân bổ về bồn này:
                            </label>
                            <div className="relative">
                              <input
                                type="number"
                                inputMode="decimal"
                                min="1"
                                step="any"
                                required
                                value={alloc.liters || ''}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  const nextAlloc = [...xmlForm.allocations];
                                  nextAlloc[idx] = { ...nextAlloc[idx], liters: val };
                                  setXmlForm({ ...xmlForm, allocations: nextAlloc });
                                }}
                                placeholder="Số lít"
                                className="w-full min-h-[44px] px-3 py-2 border border-slate-200 rounded-lg text-xs font-mono font-bold text-right text-slate-900 pr-8 focus:outline-none focus:ring-2 focus:ring-teal-500"
                              />
                              <span className="absolute right-2.5 top-3 text-xs font-bold text-slate-400 pointer-events-none">
                                L
                              </span>
                            </div>
                          </div>
                          {xmlForm.allocations.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                const nextAlloc = xmlForm.allocations.filter((_, aIdx) => aIdx !== idx);
                                setXmlForm({ ...xmlForm, allocations: nextAlloc });
                              }}
                              className="self-end sm:self-center min-h-[44px] min-w-[44px] flex items-center justify-center text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                              title="Xóa phân bổ này"
                            >
                              <i className="ph ph-trash text-lg"></i>
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Nút chia thêm bồn */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        const remaining = Math.max(0, Number(xmlForm.liters || 0) - totalAllocatedLiters);
                        const firstAvailable =
                          tankBaremTables.find((t) => !xmlForm.allocations.some((a) => a.tank_id === t.id)) ||
                          tankBaremTables[0];
                        const nextAlloc = [
                          ...(xmlForm.allocations || []),
                          {
                            id: Date.now(),
                            station_id: firstAvailable?.station_id ?? '',
                            tank_id: firstAvailable?.id || '',
                            liters: remaining,
                          },
                        ];
                        setXmlForm({ ...xmlForm, allocations: nextAlloc });
                      }}
                      className="min-h-[44px] px-4 py-2 rounded-[var(--radius-md)] bg-white border border-teal-300 text-teal-800 text-xs font-bold hover:bg-teal-50 flex items-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <i className="ph ph-plus-circle text-base text-teal-600"></i> + Chia thêm bồn
                    </button>
                    <span className="text-[11px] text-slate-500 italic">
                      Hệ thống tự động liên kết số lít nhập này với Sổ Barem & Hao hụt của Trạm.
                    </span>
                  </div>
                </div>
              )}

              {/* Nút hành động Lưu & Ghi sổ */}
              <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                {xmlForm.target_account === '1561' && totalAllocatedLiters !== Number(xmlForm.liters || 0) && (
                  <span className="text-xs font-semibold text-amber-700 flex items-center gap-1">
                    <i className="ph ph-warning"></i> Cần phân bổ đủ {formatNum(xmlForm.liters)} Lít trước khi ghi sổ
                  </span>
                )}
                <button
                  type="submit"
                  disabled={xmlForm.target_account === '1561' && totalAllocatedLiters !== Number(xmlForm.liters || 0)}
                  className={`min-h-[44px] px-6 py-2.5 rounded-[var(--radius-md)] font-bold text-xs flex items-center gap-2 transition-all ${
                    xmlForm.target_account === '1561' && totalAllocatedLiters !== Number(xmlForm.liters || 0)
                      ? 'bg-slate-200 text-slate-400 cursor-not-allowed border border-slate-300'
                      : 'bg-[var(--teal)] text-white hover:bg-[var(--teal)] cursor-pointer'
                  }`}
                >
                  <i className="ph ph-floppy-disk text-base"></i>
                  {xmlForm.target_account === '1561'
                    ? '+ Lưu & Ghi sổ nhập kho (Nợ 1561/1331 - Có 331)'
                    : `+ Lưu & Định Khoản XML (Nợ ${xmlForm.target_account} / Có 331)`}
                </button>
              </div>
            </form>
          </div>

          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                  <th className="p-3">Ký Hiệu / Số HĐ</th>
                  <th className="p-3">Ngày HĐ</th>
                  <th className="p-3">Nhà Cung Cấp / MST</th>
                  <th className="p-3 text-right">Tiền Trước Thuế</th>
                  <th className="p-3 text-right">Thuế GTGT (1331)</th>
                  <th className="p-3 text-right">Tổng Thanh Toán</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {xmlInputInvoices.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-400">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <i className="ph ph-file-code text-2xl text-slate-300"></i>
                        <span className="font-semibold text-slate-600">Chưa có hóa đơn XML đầu vào nào được tải lên</span>
                      </div>
                    </td>
                  </tr>
                ) : (
                  <>
                    {xmlInputInvoices.map((inv) => (
                      <tr key={inv.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="p-3 font-mono font-bold text-teal-700">{inv.invoice_symbol} / {inv.invoice_number}</td>
                        <td className="p-3 font-mono text-slate-600">{inv.invoice_date}</td>
                        <td className="p-3 text-slate-900">
                          <div className="font-bold">{inv.seller_name} (MST: {inv.seller_tax_code})</div>
                          <div className="text-[11px] text-slate-500 font-normal mt-0.5">{inv.item_description}</div>
                          {inv.allocations && inv.allocations.length > 0 && (
                            <div className="flex flex-wrap gap-1 mt-1">
                              {inv.allocations.map((a, i) => (
                                <span key={i} className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-teal-50 border border-teal-200 text-teal-800 text-[11px] font-mono font-bold">
                                  <i className="ph ph-gas-pump"></i> {a.tank_id}: +{formatNum(a.liters)} L
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="p-3 text-right tabular-nums font-semibold text-slate-800">{formatVND(inv.pre_tax_amount)} ₫</td>
                        <td className="p-3 text-right tabular-nums font-semibold text-teal-700">+{formatVND(inv.vat_amount)} ₫</td>
                        <td className="p-3 text-right tabular-nums font-bold text-slate-900">{formatVND(inv.total_amount)} ₫</td>
                      </tr>
                    ))}
                    <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                      <td colSpan={3} className="p-3  tracking-wider text-xs">
                        TỔNG CỘNG HÓA ĐƠN XML ({xmlInputInvoices.length} HÓA ĐƠN)
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-slate-800">
                        {formatVND(xmlInputInvoices.reduce((s, x) => s + Number(x.pre_tax_amount || 0), 0))} ₫
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-teal-900">
                        +{formatVND(xmlInputInvoices.reduce((s, x) => s + Number(x.vat_amount || 0), 0))} ₫
                      </td>
                      <td className="p-3 text-right tabular-nums font-bold text-slate-900 text-sm">
                        {formatVND(xmlInputInvoices.reduce((s, x) => s + Number(x.total_amount || 0), 0))} ₫
                      </td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Đối soát ngân hàng (TK 1121) đã hợp nhất về duy nhất 1 đầu mối tại Tài chính → Tiền gửi & Vay → Sao kê & Đối chiếu NH */}

      {/* =====================================================================
          TAB 6: TỜ KHAI THUẾ GTGT (MẪU 01/GTGT)
         ===================================================================== */}
      {activeSubTab === 'TAX_VAT' && (
        <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-6 space-y-5">
          {/* Header & Thanh công cụ chọn kỳ kê khai */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-gray-100">
            <div>
              <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
                <span>Tờ Khai Thuế Giá Trị Gia Tăng (Mẫu số 01/GTGT - Chuẩn HTKK)</span>
                {vatReturnSummary.isGlMatched ? (
                  <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    ✓ Khớp 100% Sổ Cái
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                    ⚠ Có lệch Sổ Cái
                  </span>
                )}
              </h2>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Kỳ tính thuế: <b>{vatPeriodType === 'QUARTER' ? vatQuarter : taxPeriod}</b> • Áp dụng{' '}
                <b className="text-slate-800">{vatCircularMeta.shortLabel}</b> &amp; TT 99/2025/TT-BTC{' '}
                <span className="text-slate-400">({vatCircularMeta.effectiveNote})</span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Chọn Tháng / Quý */}
              <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setVatPeriodType('MONTH')}
                  className={`px-2.5 py-1.5 rounded-md transition-all ${
                    vatPeriodType === 'MONTH' ? 'bg-white text-slate-900' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Theo Tháng
                </button>
                <button
                  type="button"
                  onClick={() => setVatPeriodType('QUARTER')}
                  className={`px-2.5 py-1.5 rounded-md transition-all ${
                    vatPeriodType === 'QUARTER' ? 'bg-white text-slate-900' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Theo Quý
                </button>
              </div>

              {vatPeriodType === 'MONTH' ? (
                <input
                  type="month"
                  value={taxPeriod}
                  onChange={(e) => setTaxPeriod(e.target.value)}
                  className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-800 focus:outline-none focus:ring-1 focus:ring-brand-500"
                />
              ) : (
                <select
                  value={vatQuarter}
                  onChange={(e) => setVatQuarter(e.target.value)}
                  className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-800 focus:outline-none focus:ring-1 focus:ring-brand-500"
                >
                  {[2026, 2027, 2028].map((yr) => (
                    <React.Fragment key={yr}>
                      <option value={`Q1-${yr}`}>Quý 1 / {yr} (T1 - T3)</option>
                      <option value={`Q2-${yr}`}>Quý 2 / {yr} (T4 - T6)</option>
                      <option value={`Q3-${yr}`}>Quý 3 / {yr} (T7 - T9)</option>
                      <option value={`Q4-${yr}`}>Quý 4 / {yr} (T10 - T12)</option>
                    </React.Fragment>
                  ))}
                </select>
              )}

              <button
                type="button"
                onClick={() => setShowVatA4Modal(true)}
                className="px-3 py-1.5 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors"
                title="Xem trước & In Tờ khai 01/GTGT khổ A4"
              >
                <i className="ph ph-printer text-sm"></i>
                <span>In A4</span>
              </button>

              <button
                type="button"
                onClick={handleExportVatExcel}
                className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors"
                title="Xuất file Excel .xlsx nạp trực tiếp HTKK"
              >
                <i className="ph ph-file-xls text-sm"></i>
                <span>Xuất Excel</span>
              </button>

              <button
                type="button"
                onClick={handleExportVatCsvForHtkk}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors"
                title="Xuất file CSV UTF-8 nạp HTKK"
              >
                <i className="ph ph-download-simple text-sm"></i>
                <span>CSV</span>
              </button>
            </div>
          </div>

          {/* Bảng Chỉ Tiêu Tờ Khai 01/GTGT (Đầy đủ mã [21] đến [43]) */}
          <div className="overflow-x-auto border border-gray-200 rounded-[var(--radius-md)]">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 text-slate-700 text-xs  tracking-wider font-semibold border-b border-gray-200">
                  <th className="p-3 border-r border-gray-200">Chỉ Tiêu Tờ Khai 01/GTGT</th>
                  <th className="p-3 text-center border-r border-gray-200 w-20">Mã</th>
                  <th className="p-3 text-right border-r border-gray-200 w-44">Giá Trị HHDV (VNĐ)</th>
                  <th className="p-3 text-right border-r border-gray-200 w-44">Thuế GTGT (VNĐ)</th>
                  <th className="p-3 text-left w-56">Căn Cứ Hạch Toán / Ghi Chú</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {/* [21] */}
                <tr className="hover:bg-slate-50/50">
                  <td className="p-2.5 font-medium border-r border-gray-200">Không phát sinh hoạt động mua, bán trong kỳ</td>
                  <td className="p-2.5 text-center font-mono font-bold text-slate-600 border-r border-gray-200">[21]</td>
                  <td className="p-2.5 text-right font-mono text-slate-400 border-r border-gray-200">-</td>
                  <td className="p-2.5 text-right font-mono text-slate-400 border-r border-gray-200">-</td>
                  <td className="p-2.5 text-slate-500 text-[11px]">Không tích (Doanh nghiệp đang hoạt động)</td>
                </tr>

                {/* [22] */}
                <tr className="bg-teal-50/30 hover:bg-teal-50/50">
                  <td className="p-2.5 font-medium border-r border-gray-200">
                    <div className="flex items-center justify-between">
                      <span>Thuế GTGT còn được khấu trừ kỳ trước chuyển sang</span>
                      {isEditingBox22 ? (
                        <div className="flex items-center gap-1">
                          <CurrencyInput
                            value={vatBox22Override ?? vatReturnSummary.carryForwardPrev}
                            onChange={(val) => setVatBox22Override(val)}
                            className="w-32 px-1.5 py-0.5 border border-teal-400 rounded font-mono text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => setIsEditingBox22(false)}
                            className="px-1.5 py-0.5 bg-teal-600 text-white rounded text-[11px] font-bold"
                          >
                            Lưu
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setVatBox22Override(null);
                              setIsEditingBox22(false);
                            }}
                            className="px-1.5 py-0.5 bg-slate-200 text-slate-700 rounded text-[11px]"
                            title="Khôi phục số dư Nợ đầu kỳ TK 1331"
                          >
                            Khôi phục
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setIsEditingBox22(true)}
                          className="text-[11px] text-teal-700 hover:underline font-semibold"
                        >
                          [Sửa]
                        </button>
                      )}
                    </div>
                  </td>
                  <td className="p-2.5 text-center font-mono font-bold text-teal-800 border-r border-gray-200">[22]</td>
                  <td className="p-2.5 text-right font-mono text-slate-400 border-r border-gray-200">-</td>
                  <td className="p-2.5 text-right font-mono font-bold text-teal-700 tabular-nums border-r border-gray-200">
                    {formatVND(vatReturnSummary.box22)} ₫
                  </td>
                  <td className="p-2.5 text-slate-500 text-[11px]">
                    Dư Nợ đầu kỳ TK 1331 ({formatVND(vatReturnSummary.carryForwardPrev)} ₫)
                  </td>
                </tr>

                {/* HHDV MUA VÀO */}
                <tr className="bg-slate-50/70 font-semibold text-slate-800">
                  <td colSpan={5} className="p-2">
                    A. HÀNG HÓA, DỊCH VỤ MUA VÀO TRONG KỲ
                  </td>
                </tr>
                <tr className="hover:bg-slate-50/50">
                  <td className="p-2.5 pl-6 border-r border-gray-200">Giá trị của hàng hóa, dịch vụ mua vào</td>
                  <td className="p-2.5 text-center font-mono font-bold text-slate-700 border-r border-gray-200">[23]</td>
                  <td className="p-2.5 text-right font-mono font-bold text-slate-800 tabular-nums border-r border-gray-200">
                    {formatVND(vatReturnSummary.box23)} ₫
                  </td>
                  <td className="p-2.5 text-right font-mono text-slate-400 border-r border-gray-200">-</td>
                  <td className="p-2.5 text-slate-500 text-[11px]">Hóa đơn đầu vào mua xăng dầu & chi phí</td>
                </tr>
                <tr className="hover:bg-slate-50/50">
                  <td className="p-2.5 pl-6 border-r border-gray-200">Thuế GTGT của hàng hóa, dịch vụ mua vào</td>
                  <td className="p-2.5 text-center font-mono font-bold text-slate-700 border-r border-gray-200">[24]</td>
                  <td className="p-2.5 text-right font-mono text-slate-400 border-r border-gray-200">-</td>
                  <td className="p-2.5 text-right font-mono font-bold text-[var(--teal)] tabular-nums border-r border-gray-200">
                    {formatVND(vatReturnSummary.box24)} ₫
                  </td>
                  <td className="p-2.5 text-slate-500 text-[11px]">Tổng thuế GTGT trên hóa đơn mua vào</td>
                </tr>
                <tr className="bg-[var(--teal-soft)] hover:bg-[var(--teal-soft)] font-semibold">
                  <td className="p-2.5 pl-6 border-r border-gray-200 text-[var(--teal)]">
                    Tổng số thuế GTGT được khấu trừ kỳ này
                  </td>
                  <td className="p-2.5 text-center font-mono font-bold text-[var(--teal)] border-r border-gray-200">[25]</td>
                  <td className="p-2.5 text-right font-mono text-slate-400 border-r border-gray-200">-</td>
                  <td className="p-2.5 text-right font-mono font-bold text-[var(--teal)] tabular-nums border-r border-gray-200">
                    {formatVND(vatReturnSummary.box25)} ₫
                  </td>
                  <td className="p-2.5 text-slate-600 text-[11px]">
                    Đủ điều kiện khấu trừ (Đối chiếu Nợ TK 1331)
                  </td>
                </tr>

                {/* HHDV BÁN RA */}
                <tr className="bg-slate-50/70 font-semibold text-slate-800">
                  <td colSpan={5} className="p-2">
                    B. HÀNG HÓA, DỊCH VỤ BÁN RA TRONG KỲ
                  </td>
                </tr>
                <tr className="hover:bg-slate-50/50">
                  <td className="p-2.5 pl-6 border-r border-gray-200">Hàng hóa, dịch vụ bán ra không chịu thuế (KCT)</td>
                  <td className="p-2.5 text-center font-mono font-bold text-slate-600 border-r border-gray-200">[26]</td>
                  <td className="p-2.5 text-right font-mono text-slate-700 tabular-nums border-r border-gray-200">
                    {formatVND(vatReturnSummary.box26)} ₫
                  </td>
                  <td className="p-2.5 text-right font-mono text-slate-400 border-r border-gray-200">-</td>
                  <td className="p-2.5 text-slate-500 text-[11px]">HHDV không thuộc diện chịu thuế</td>
                </tr>
                <tr className="hover:bg-slate-50/50">
                  <td className="p-2.5 pl-6 border-r border-gray-200">Hàng hóa, dịch vụ bán ra chịu thuế suất 0%</td>
                  <td className="p-2.5 text-center font-mono font-bold text-slate-600 border-r border-gray-200">[27]</td>
                  <td className="p-2.5 text-right font-mono text-slate-700 tabular-nums border-r border-gray-200">
                    {formatVND(vatReturnSummary.box27)} ₫
                  </td>
                  <td className="p-2.5 text-right font-mono text-slate-400 border-r border-gray-200">-</td>
                  <td className="p-2.5 text-slate-500 text-[11px]">Xuất khẩu / Dịch vụ quốc tế</td>
                </tr>
                <tr className="hover:bg-slate-50/50">
                  <td className="p-2.5 pl-6 border-r border-gray-200">Hàng hóa, dịch vụ bán ra chịu thuế suất 5%</td>
                  <td className="p-2.5 text-center font-mono font-bold text-slate-600 border-r border-gray-200">[28]/[29]</td>
                  <td className="p-2.5 text-right font-mono text-slate-700 tabular-nums border-r border-gray-200">
                    {formatVND(vatReturnSummary.box28)} ₫
                  </td>
                  <td className="p-2.5 text-right font-mono text-slate-700 tabular-nums border-r border-gray-200">
                    {formatVND(vatReturnSummary.box29)} ₫
                  </td>
                  <td className="p-2.5 text-slate-500 text-[11px]">Thuế suất ưu đãi 5%</td>
                </tr>
                <tr className="hover:bg-slate-50/50">
                  <td className="p-2.5 pl-6 border-r border-gray-200">Hàng hóa, dịch vụ bán ra chịu thuế suất 8% (NQ 43)</td>
                  <td className="p-2.5 text-center font-mono font-bold text-slate-600 border-r border-gray-200">[30]/[31]</td>
                  <td className="p-2.5 text-right font-mono text-slate-700 tabular-nums border-r border-gray-200">
                    {formatVND(vatReturnSummary.box30)} ₫
                  </td>
                  <td className="p-2.5 text-right font-mono text-slate-700 tabular-nums border-r border-gray-200">
                    {formatVND(vatReturnSummary.box31)} ₫
                  </td>
                  <td className="p-2.5 text-slate-500 text-[11px]">Giảm 2% thuế GTGT theo Nghị quyết Quốc hội</td>
                </tr>
                <tr className="bg-amber-50/20 hover:bg-amber-50/40">
                  <td className="p-2.5 pl-6 border-r border-gray-200 font-semibold text-slate-900">
                    Hàng hóa, dịch vụ bán ra chịu thuế suất 10% (Xăng dầu & Nhớt)
                  </td>
                  <td className="p-2.5 text-center font-mono font-bold text-slate-800 border-r border-gray-200">[32]/[33]</td>
                  <td className="p-2.5 text-right font-mono font-bold text-slate-900 tabular-nums border-r border-gray-200">
                    {formatVND(vatReturnSummary.box32)} ₫
                  </td>
                  <td className="p-2.5 text-right font-mono font-bold text-amber-700 tabular-nums border-r border-gray-200">
                    {formatVND(vatReturnSummary.box33)} ₫
                  </td>
                  <td className="p-2.5 text-slate-600 text-[11px]">Doanh thu mặt hàng xăng dầu chính</td>
                </tr>
                <tr className="hover:bg-slate-50/50">
                  <td className="p-2.5 pl-6 border-r border-gray-200">Hàng hóa, dịch vụ bán ra không phải kê khai, tính nộp thuế GTGT (KKKNT)</td>
                  <td className="p-2.5 text-center font-mono font-bold text-slate-600 border-r border-gray-200">[32a]</td>
                  <td className="p-2.5 text-right font-mono text-slate-700 tabular-nums border-r border-gray-200">
                    {formatVND(vatReturnSummary.box32a)} ₫
                  </td>
                  <td className="p-2.5 text-right font-mono text-slate-400 border-r border-gray-200">-</td>
                  <td className="p-2.5 text-slate-500 text-[11px]">Bán hàng đại lý / Không kê khai tính nộp thuế</td>
                </tr>
                {vatCircularMeta.code === 'TT89' && (
                  <tr className="hover:bg-slate-50/50">
                    <td className="p-2.5 pl-6 border-r border-gray-200">Hàng hóa, dịch vụ không tính vào giá tính thuế GTGT</td>
                    <td className="p-2.5 text-center font-mono font-bold text-slate-600 border-r border-gray-200">[32b]</td>
                    <td className="p-2.5 text-right font-mono text-slate-700 tabular-nums border-r border-gray-200">
                      {formatVND(vatReturnSummary.box32b || 0)} ₫
                    </td>
                    <td className="p-2.5 text-right font-mono text-slate-400 border-r border-gray-200">-</td>
                    <td className="p-2.5 text-slate-500 text-[11px]">Chỉ tiêu bổ sung theo Thông tư 89/2026/TT-BTC</td>
                  </tr>
                )}
                <tr className="bg-slate-100/70 font-bold text-slate-900 border-t border-gray-300">
                  <td className="p-2.5 border-r border-gray-200 ">Tổng Doanh Thu & Thuế GTGT Bán Ra</td>
                  <td className="p-2.5 text-center font-mono border-r border-gray-200">[34]/[35]</td>
                  <td className="p-2.5 text-right font-mono tabular-nums border-r border-gray-200">
                    {formatVND(vatReturnSummary.box34)} ₫
                  </td>
                  <td className="p-2.5 text-right font-mono tabular-nums text-amber-800 border-r border-gray-200">
                    {formatVND(vatReturnSummary.box35)} ₫
                  </td>
                  <td className="p-2.5 text-slate-600 text-[11px] font-normal">
                    {vatCircularMeta.code === 'TT89'
                      ? '[34] = [26]+[27]+[28]+[30]+[32]+[32a]+[32b] • [35] = [29]+[31]+[33]'
                      : '[34] = [26]+[27]+[28]+[30]+[32]+[32a] • [35] = [29]+[31]+[33]'}
                  </td>
                </tr>
                {vatCircularMeta.code === 'TT89' && (
                  <tr className="hover:bg-slate-50/50">
                    <td className="p-2.5 pl-6 border-r border-gray-200">Hàng hóa, dịch vụ không thuộc phạm vi điều chỉnh của pháp luật thuế GTGT</td>
                    <td className="p-2.5 text-center font-mono font-bold text-slate-600 border-r border-gray-200">[34a]</td>
                    <td className="p-2.5 text-right font-mono text-slate-700 tabular-nums border-r border-gray-200">
                      {formatVND(vatReturnSummary.box34a || 0)} ₫
                    </td>
                    <td className="p-2.5 text-right font-mono text-slate-400 border-r border-gray-200">-</td>
                    <td className="p-2.5 text-slate-500 text-[11px]">Chỉ tiêu bổ sung theo Thông tư 89/2026/TT-BTC</td>
                  </tr>
                )}

                {/* XÁC ĐỊNH NGHĨA VỤ THUẾ */}
                <tr className="bg-slate-50/70 font-semibold text-slate-800">
                  <td colSpan={5} className="p-2">
                    C. NGHĨA VỤ THUẾ GIÁ TRỊ GIA TĂNG PHÁT SINH TRONG KỲ
                  </td>
                </tr>
                <tr className="hover:bg-slate-50/50">
                  <td className="p-2.5 pl-6 border-r border-gray-200 font-medium">
                    Thuế GTGT phát sinh trong kỳ ([35] - [25])
                  </td>
                  <td className="p-2.5 text-center font-mono font-bold text-slate-700 border-r border-gray-200">[36]</td>
                  <td className="p-2.5 text-right font-mono text-slate-400 border-r border-gray-200">-</td>
                  <td className={`p-2.5 text-right font-mono font-bold tabular-nums border-r border-gray-200 ${
                    vatReturnSummary.box36 >= 0 ? 'text-amber-700' : 'text-[var(--teal)]'
                  }`}>
                    {vatReturnSummary.box36 >= 0 ? '+' : ''}{formatVND(vatReturnSummary.box36)} ₫
                  </td>
                  <td className="p-2.5 text-slate-500 text-[11px]">
                    {vatReturnSummary.box36 >= 0 ? 'Thuế đầu ra lớn hơn đầu vào' : 'Thuế đầu vào lớn hơn đầu ra'}
                  </td>
                </tr>
                {vatReturnSummary.box40 > 0 ? (
                  <tr className="bg-rose-50/60 font-bold text-rose-900 border-t-2 border-rose-300">
                    <td className="p-3 border-r border-gray-200">
                      Thuế GTGT còn phải nộp trong kỳ ([36] - [22])
                    </td>
                    <td className="p-3 text-center font-mono text-rose-800 border-r border-gray-200">[40]</td>
                    <td className="p-3 text-right font-mono text-slate-400 border-r border-gray-200">-</td>
                    <td className="p-3 text-right font-mono text-rose-700 tabular-nums text-sm border-r border-gray-200">
                      {formatVND(vatReturnSummary.box40)} ₫
                    </td>
                    <td className="p-3 text-rose-700 text-[11px] font-normal">
                      Phải nộp vào Ngân sách Nhà nước trước ngày 20 (hoặc cuối tháng sau quý)
                    </td>
                  </tr>
                ) : (
                  <tr className="bg-emerald-50/60 font-bold text-emerald-900 border-t-2 border-emerald-300">
                    <td className="p-3 border-r border-gray-200">
                      Thuế GTGT còn được khấu trừ chuyển kỳ sau ([22] - [36])
                    </td>
                    <td className="p-3 text-center font-mono text-emerald-800 border-r border-gray-200">[43]</td>
                    <td className="p-3 text-right font-mono text-slate-400 border-r border-gray-200">-</td>
                    <td className="p-3 text-right font-mono text-emerald-700 tabular-nums text-sm border-r border-gray-200">
                      {formatVND(vatReturnSummary.box43)} ₫
                    </td>
                    <td className="p-3 text-emerald-700 text-[11px] font-normal">
                      Chuyển sang chỉ tiêu [22] của tờ khai thuế kỳ tiếp theo
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Thanh Đối Chiếu Sổ Cái Kế Toán Tự Động (GL Cross-Check theo TT 99) */}
          <div className="bg-slate-50/80 border border-slate-200/80 rounded-[var(--radius-md)] p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className={`w-2.5 h-2.5 rounded-full ${vatReturnSummary.isGlMatched ? 'bg-emerald-500' : 'bg-amber-500'}`}></div>
                <h3 className="text-xs font-bold text-slate-800  tracking-wider">
                  Đối Chiếu Số Liệu Với Sổ Cái Kế Toán TT99 (GL Cross-Check)
                </h3>
              </div>
              <span className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${
                vatReturnSummary.isGlMatched
                  ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                  : 'bg-amber-100 text-amber-800 border border-amber-200'
              }`}>
                {vatReturnSummary.isGlMatched
                  ? '✓ Khớp 100% Sổ Cái (Sẵn sàng nạp HTKK)'
                  : '⚠ Có chênh lệch cần kiểm tra'}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {/* Cột 1: Thuế Mua vào [25] vs Nợ 1331 */}
              <div className="bg-white p-3 rounded-lg border border-slate-200/60 space-y-1">
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>Thuế Mua Vào [25]</span>
                  <span className="font-semibold text-slate-700">Nợ TK 1331</span>
                </div>
                <div className="flex items-baseline justify-between font-mono">
                  <span className="text-xs font-bold text-[var(--teal)]">{formatVND(vatReturnSummary.box25)} ₫</span>
                  <span className="text-xs font-semibold text-slate-800">{formatVND(vatReturnSummary.gl1331Debit)} ₫</span>
                </div>
                <div className="pt-1 border-t border-slate-100 flex items-center justify-between text-[11px]">
                  <span className="text-slate-400">Chênh lệch:</span>
                  <span className={`font-mono font-bold ${vatReturnSummary.isVatInMatched ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {vatReturnSummary.diffDeductible === 0 ? '✓ 0 ₫' : `${vatReturnSummary.diffDeductible > 0 ? '+' : ''}${formatVND(vatReturnSummary.diffDeductible)} ₫`}
                  </span>
                </div>
              </div>

              {/* Cột 2: Thuế Bán ra [35] vs Có 33311 */}
              <div className="bg-white p-3 rounded-lg border border-slate-200/60 space-y-1">
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>Thuế Bán Ra [35]</span>
                  <span className="font-semibold text-slate-700">Có TK 33311</span>
                </div>
                <div className="flex items-baseline justify-between font-mono">
                  <span className="text-xs font-bold text-amber-700">{formatVND(vatReturnSummary.box35)} ₫</span>
                  <span className="text-xs font-semibold text-slate-800">{formatVND(vatReturnSummary.gl33311Credit)} ₫</span>
                </div>
                <div className="pt-1 border-t border-slate-100 flex items-center justify-between text-[11px]">
                  <span className="text-slate-400">Chênh lệch:</span>
                  <span className={`font-mono font-bold ${vatReturnSummary.isVatOutMatched ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {vatReturnSummary.diffOutput === 0 ? '✓ 0 ₫' : `${vatReturnSummary.diffOutput > 0 ? '+' : ''}${formatVND(vatReturnSummary.diffOutput)} ₫`}
                  </span>
                </div>
              </div>

              {/* Cột 3: Nghĩa vụ thuế cuối kỳ [40] / [43] */}
              <div className="bg-white p-3 rounded-lg border border-slate-200/60 space-y-1">
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>Nghĩa vụ Thuế</span>
                  <span className="font-semibold text-slate-700">Trạng Thái Kỳ</span>
                </div>
                <div className="flex items-baseline justify-between font-mono">
                  {vatReturnSummary.box40 > 0 ? (
                    <span className="text-xs font-bold text-rose-700">Phải nộp [40]: {formatVND(vatReturnSummary.box40)} ₫</span>
                  ) : (
                    <span className="text-xs font-bold text-emerald-700">Khấu trừ [43]: {formatVND(vatReturnSummary.box43)} ₫</span>
                  )}
                  <span className="text-[11px] font-bold text-slate-600">
                    {vatReturnSummary.box40 > 0 ? 'Nộp NSNN' : 'Chuyển kỳ sau'}
                  </span>
                </div>
                <div className="pt-1 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                  <span>Bút toán Bước 4 (Chốt kỳ):</span>
                  <span className="font-semibold text-teal-700">Nợ 33311 / Có 1331</span>
                </div>
              </div>
            </div>
          </div>

          {/* Bảng Kê Chi Tiết Hóa Đơn Điện Tử Bán Ra (Đồng bộ M-Invoice) */}
          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-slate-800  tracking-wider flex items-center gap-1.5">
                <i className="ph ph-receipt text-[var(--teal)]"></i>
                <span>Bảng Kê Hóa Đơn Điện Tử Bán Ra Chi Tiết (M-Invoice)</span>
              </h3>
              <span className="text-[11px] text-slate-500 font-medium">
                Khớp 100% với phụ lục Bảng kê thuế GTGT bán ra (Bao gồm nhóm Công ty vãng lai)
              </span>
            </div>

            <div className="overflow-x-auto border border-slate-200/80 rounded-[var(--radius-md)]">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600  text-[11px] font-semibold border-b border-slate-200">
                    <th className="p-3">Ký Hiệu / Số HĐ</th>
                    <th className="p-3">Ngày Lập</th>
                    <th className="p-3">Tên Khách Hàng / Đơn Vị</th>
                    <th className="p-3">Mã Số Thuế</th>
                    <th className="p-3 text-right">Doanh Thu Chưa Thuế</th>
                    <th className="p-3 text-right">Thuế GTGT</th>
                    <th className="p-3 text-right font-bold">Tổng Thanh Toán</th>
                    <th className="p-3 text-center">Phân Tầng</th>
                    <th className="p-3 text-center">Trạng Thái</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {vatReturnSummary.validSales.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="p-6 text-center text-slate-400 italic">
                        Chưa có dữ liệu hóa đơn bán ra trong kỳ. Vui lòng đồng bộ hoặc nhập bảng kê tại tab Kho HĐĐT (Cổng thuế) → HĐ Bán ra.
                      </td>
                    </tr>
                  ) : (
                    vatReturnSummary.validSales.map((inv) => (
                      <tr key={inv.id} className="hover:bg-slate-50/70">
                        <td className="p-3 font-mono font-bold text-slate-800 whitespace-nowrap">
                          {inv.serial}/{inv.invoice_no}
                        </td>
                        <td className="p-3 font-mono text-slate-600 whitespace-nowrap">{inv.invoice_date}</td>
                        <td className="p-3 font-medium text-slate-900 max-w-xs truncate" title={inv.buyer_name}>
                          {inv.buyer_name}
                        </td>
                        <td className="p-3 font-mono font-bold text-slate-700 whitespace-nowrap">
                          {inv.buyer_tax_code || '-'}
                        </td>
                        <td className="p-3 text-right tabular-nums text-slate-800">
                          {formatVND(inv.total_pre_tax)} ₫
                        </td>
                        <td className="p-3 text-right tabular-nums text-[var(--teal)] font-semibold">
                          {formatVND(inv.total_vat)} ₫
                        </td>
                        <td className="p-3 text-right tabular-nums font-bold text-slate-900">
                          {formatVND(inv.total_amount)} ₫
                        </td>
                        <td className="p-3 text-center whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                              inv.classification === 'B2B_CREDIT'
                                ? 'bg-purple-50 text-purple-700 border border-purple-200'
                                : inv.classification === 'COMPANY_CASH'
                                ? 'bg-teal-50 text-teal-700 border border-teal-200'
                                : 'bg-slate-100 text-slate-600 border border-slate-200'
                            }`}
                          >
                            {inv.classification === 'B2B_CREDIT'
                              ? 'B2B Công nợ'
                              : inv.classification === 'COMPANY_CASH'
                              ? 'Cty Trả ngay'
                              : 'Khách lẻ'}
                          </span>
                        </td>
                        <td className="p-3 text-center whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                              inv.invoice_status === 'CANCELLED'
                                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            }`}
                          >
                            {inv.invoice_status === 'CANCELLED' ? 'Đã hủy' : 'Đã ký'}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          TAB 7: TỜ KHAI THUẾ TNCN (05/KK-TNCN) & TẠM TÍNH THUẾ TNDN (03/TNDN)
          (Tự động áp dụng TT 80/2021 cho kỳ <= 06/2026 và TT 89/2026 từ 01/07/2026)
         ===================================================================== */}
      {activeSubTab === 'TAX_PIT_CIT' && (
        <div className="space-y-4">
          <div className="bg-white border border-gray-200 rounded-[var(--radius-md)] px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-bold text-slate-900">
                Hồ Sơ Kê Khai Thuế TNCN (05/KK-TNCN) &amp; Thuế TNDN (03/TNDN) — Kỳ {taxPeriod}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Căn cứ pháp lý áp dụng: <b className="text-slate-800">{pitCitCircularMeta.shortLabel}</b>
                {pitCitCircularMeta.code === 'TT89'
                  ? ' — Lưu ý: Từ 01/07/2026 bãi bỏ khai thuế TNCN theo tháng, doanh nghiệp thực hiện kê khai 05/KK-TNCN theo Quý.'
                  : ' — Áp dụng cho kỳ tính thuế trước 01/07/2026.'}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="month"
                value={taxPeriod}
                onChange={(e) => setTaxPeriod(e.target.value)}
                className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white font-semibold"
              />
              <Button
                type="button"
                variant="primary"
                size="sm"
                icon="ph-printer"
                onClick={() => setShowPitCitA4Modal(true)}
              >
                In A4 (05/KK-TNCN &amp; 03/TNDN)
              </Button>
            </div>
          </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
          {/* Tờ khai Thuế TNCN 05/KK-TNCN */}
          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-6 space-y-4">
            <h3 className="text-base font-bold text-gray-900">
              1. Tờ Khai Khấu Trừ Thuế TNCN (Mẫu 05/KK-TNCN — {pitCitCircularMeta.shortLabel})
            </h3>
            <table className="w-full border-collapse border border-gray-200">
              <tbody>
                <tr>
                  <td className="border border-gray-200 p-3">Tổng số người lao động hưởng lương</td>
                  <td className="border border-gray-200 p-3 text-right font-bold">{payrollRecords.length} người</td>
                </tr>
                <tr>
                  <td className="border border-gray-200 p-3">Tổng thu nhập chịu thuế trả cho cá nhân [22]</td>
                  <td className="border border-gray-200 p-3 text-right font-bold">{formatVND(pitAndCitSummary.totalGrossPaid)} ₫</td>
                </tr>
                <tr>
                  <td className="border border-gray-200 p-3">Tổng thu nhập tính thuế sau giảm trừ gia cảnh 2026 [27]</td>
                  <td className="border border-gray-200 p-3 text-right font-bold">{formatVND(pitAndCitSummary.totalTaxableIncome)} ₫</td>
                </tr>
                <tr className="bg-amber-50 font-bold text-amber-900">
                  <td className="border border-gray-200 p-3">Tổng số thuế TNCN đã khấu trừ phải nộp (TK 3335) [32]</td>
                  <td className="border border-gray-200 p-3 text-right text-sm">{formatVND(pitAndCitSummary.totalPitWithheld)} ₫</td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Tạm tính Thuế TNDN Quý (20%) */}
          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h3 className="text-base font-bold text-gray-900">
                2. Bảng Tạm Tính Thuế Thu Nhập Doanh Nghiệp (Thuế Suất 20% - Mẫu 03/TNDN)
              </h3>
              <span className="text-xs px-2.5 py-1 bg-amber-50 text-amber-800 rounded-[var(--radius-sm)] font-semibold border border-amber-200 w-fit">
                Tự động gom Chi phí không được trừ [Chỉ tiêu B4]
              </span>
            </div>
            <table className="w-full border-collapse border border-gray-200">
              <tbody>
                <tr>
                  <td className="border border-gray-200 p-3">Tổng doanh thu bán hàng & hoạt động tài chính [A1 Doanh thu]</td>
                  <td className="border border-gray-200 p-3 text-right font-bold">{formatVND(pitAndCitSummary.rev)} ₫</td>
                </tr>
                <tr>
                  <td className="border border-gray-200 p-3">Tổng chi phí kế toán phát sinh trong kỳ</td>
                  <td className="border border-gray-200 p-3 text-right font-bold">-{formatVND(pitAndCitSummary.exp)} ₫</td>
                </tr>
                <tr>
                  <td className="border border-gray-200 p-3 font-semibold text-gray-700">Lợi nhuận kế toán trước thuế TNDN [Chỉ tiêu A1 = Doanh thu - Tổng chi phí]</td>
                  <td className="border border-gray-200 p-3 text-right font-bold text-[var(--teal)]">{formatVND(pitAndCitSummary.profitBeforeTax)} ₫</td>
                </tr>
                <tr className="bg-amber-50 text-amber-900">
                  <td className="border border-gray-200 p-3">
                    <div className="font-bold">Chỉ tiêu [B4] - Các khoản chi không được trừ khi xác định TNCT:</div>
                    <div className="text-xs text-amber-700 mt-0.5">
                      (Tự động gom từ TK 6358 lãi vay vượt trần, TK 8118 phạt VPHC và các bút toán đánh cờ loại trừ B4)
                    </div>
                  </td>
                  <td className="border border-gray-200 p-3 text-right font-bold text-amber-900">
                    +{formatVND(pitAndCitSummary.nonDeductibleExpenseB4)} ₫
                  </td>
                </tr>
                <tr className="bg-[var(--teal-soft)] font-semibold text-[var(--teal)]">
                  <td className="border border-gray-200 p-3">Thu nhập chịu thuế TNDN tạm tính [B14 = A1 + B4]</td>
                  <td className="border border-gray-200 p-3 text-right font-bold text-[var(--teal)]">{formatVND(pitAndCitSummary.taxableProfit)} ₫</td>
                </tr>
                <tr className="bg-green-50 font-bold text-green-900">
                  <td className="border border-gray-200 p-3">Thuế TNDN tạm nộp (20% x Thu nhập chịu thuế tính thuế)</td>
                  <td className="border border-gray-200 p-3 text-right text-sm">{formatVND(pitAndCitSummary.estimatedCit20Pct)} ₫</td>
                </tr>
              </tbody>
            </table>

            {pitAndCitSummary.b4Entries && pitAndCitSummary.b4Entries.length > 0 && (
              <div className="mt-3 p-3 bg-gray-50 border border-gray-200 rounded-lg text-xs space-y-1.5">
                <div className="font-bold text-gray-700">Chi tiết bút toán gom vào Chỉ tiêu B4 trong kỳ {taxPeriod}:</div>
                <div className="max-h-36 overflow-y-auto space-y-1">
                  {pitAndCitSummary.b4Entries.map((e, idx) => (
                    <div key={idx} className="flex justify-between items-center text-gray-600 border-b border-gray-100 pb-1">
                      <span>[{e.entry_date}] {e.voucher_no} - TK {e.debit_account}: {e.description}</span>
                      <span className="font-semibold text-amber-800 ml-2">+{formatVND(e.amount)} ₫</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
        </div>
      )}

      {/* =====================================================================
          TAB 8: ĐỐI SOÁT TRỤ BƠM VS. HÓA ĐƠN ĐIỆN TỬ (NGHỊ ĐỊNH 70/2025/NĐ-CP)
         ===================================================================== */}
      {activeSubTab === 'PUMP_INVOICE_AUDIT' && (
        <div className="space-y-4">
          {supplementaryNotice && (
            <div className="p-3.5 rounded-[var(--radius-md)] bg-green-50 border border-green-200 text-xs font-bold text-green-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <i className="ph ph-check-circle text-lg text-green-600"></i>
                <span>{supplementaryNotice}</span>
              </div>
              <button onClick={() => setSupplementaryNotice('')} className="text-green-600 hover:text-green-800">
                <i className="ph ph-x"></i>
              </button>
            </div>
          )}

          {/* KPI Tóm Tắt Khớp Lệnh NĐ 70 Toàn Hệ Thống */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white p-4 rounded-[var(--radius-md)] border border-gray-100">
              <span className="text-xs font-semibold text-gray-500 ">Tổng Lít Trụ Bơm (ShiftLogs)</span>
              <p className="text-xl font-bold text-gray-900 mt-1">
                {pumpInvoiceAuditData.totalPumpLiters.toLocaleString('vi-VN')} L
              </p>
              <p className="text-[11px] text-gray-400 mt-0.5">Dữ liệu từ Totalizer các vòi bơm</p>
            </div>

            <div className="bg-white p-4 rounded-[var(--radius-md)] border border-gray-100">
              <span className="text-xs font-semibold text-gray-500 ">Tổng Lít Đã Xuất HĐĐT</span>
              <p className="text-xl font-bold text-[var(--teal)] mt-1">
                {pumpInvoiceAuditData.totalInvoiceLiters.toLocaleString('vi-VN')} L
              </p>
              <p className="text-[11px] text-gray-400 mt-0.5">
                {pumpInvoiceAuditData.totalInvoiceCount} Hóa đơn điện tử phát hành
              </p>
            </div>

            <div className={`p-4 rounded-[var(--radius-md)] border ${
              pumpInvoiceAuditData.totalDiffLiters === 0
                ? 'bg-green-50 border-green-200 text-green-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}>
              <span className="text-xs font-bold ">Chênh Lệch Toàn Hệ Thống</span>
              <p className={`text-xl font-bold mt-1 ${
                pumpInvoiceAuditData.totalDiffLiters === 0 ? 'text-green-700' : 'text-red-700'
              }`}>
                {pumpInvoiceAuditData.totalDiffLiters > 0 ? '+' : ''}
                {pumpInvoiceAuditData.totalDiffLiters.toLocaleString('vi-VN')} L
              </p>
              <p className="text-[11px] mt-0.5">
                {pumpInvoiceAuditData.totalDiffLiters === 0
                  ? '✓ Hoàn thành 100% nghĩa vụ NĐ 70'
                  : '⚠️ Cần lập hóa đơn bù phần bơm chưa xuất'}
              </p>
            </div>

            <div className="bg-white p-4 rounded-[var(--radius-md)] border border-gray-100">
              <span className="text-xs font-semibold text-gray-500 ">Tỷ Lệ Khớp Trung Bình</span>
              <p className="text-xl font-bold text-[var(--teal)] mt-1">
                {pumpInvoiceAuditData.overallMatchPercent}%
              </p>
              <p className="text-[11px] text-gray-400 mt-0.5">Chỉ tiêu quy định bắt buộc: 100%</p>
            </div>
          </div>

          {/* Bảng Chi Tiết So Sánh Từng Ngày & Từng Trạm */}
          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <div className="p-4 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="font-bold text-gray-900 text-sm">
                  Bảng Đối Soát Tổng Lít Bán Tại Trụ vs. Lít Xuất HĐĐT (Nghị định 70/2025/NĐ-CP)
                </h3>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                    <th className="p-3">Ngày Đối Soát</th>
                    <th className="p-3">Cửa Hàng Xăng Dầu</th>
                    <th className="p-3 text-right">Lít Bán Trụ Bơm (L)</th>
                    <th className="p-3 text-right">Trừ K.Định Hoàn Bồn (L)</th>
                    <th className="p-3 text-right">Tiền Bán Trụ Bơm (₫)</th>
                    <th className="p-3 text-center">Số HĐĐT</th>
                    <th className="p-3 text-right">Lít Xuất HĐĐT (L)</th>
                    <th className="p-3 text-right">Tiền HĐĐT (₫)</th>
                    <th className="p-3 text-right">Chênh Lệch Lít</th>
                    <th className="p-3 text-center">Tỷ Lệ Khớp</th>
                    <th className="p-3 text-center">Trạng Thái & Xử Lý</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {pumpInvoiceAuditData.rows.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="py-12 text-center text-slate-400">
                        <div className="flex flex-col items-center justify-center gap-2">
                          <i className="ph ph-gas-pump text-2xl text-slate-300"></i>
                          <span className="font-semibold text-slate-600">Chưa có dữ liệu đối soát trụ bơm vs HĐĐT trong kỳ</span>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    <>
                      {pumpInvoiceAuditData.rows.map((row, idx) => (
                        <tr
                          key={idx}
                          className={
                            !row.is_matched
                              ? 'bg-rose-50/70 border-l-4 border-l-rose-500 hover:bg-rose-100/60 transition-colors'
                              : 'hover:bg-slate-50/70 transition-colors'
                          }
                        >
                          <td className="p-3 font-semibold font-mono text-slate-900">{row.date}</td>
                          <td className="p-3 font-medium text-slate-800">
                            <span className="font-bold text-teal-700 bg-teal-50 border border-teal-200 px-1.5 py-0.5 rounded text-[11px] mr-1.5">
                              {row.station_code}
                            </span>
                            {row.station_name}
                          </td>
                          <td className="p-3 text-right tabular-nums font-mono font-bold text-slate-900">
                            {row.pump_liters.toLocaleString('vi-VN')} L
                          </td>
                          <td className="p-3 text-right tabular-nums font-mono text-[var(--teal)] font-semibold">
                            {Number(row.calibration_return_liters || 0) > 0 ? `-${Number(row.calibration_return_liters).toLocaleString('vi-VN')} L` : '-'}
                          </td>
                          <td className="p-3 text-right tabular-nums font-mono text-slate-700">
                            {formatVND(row.pump_amount)} ₫
                          </td>
                          <td className="p-3 text-center tabular-nums font-bold text-teal-700">
                            {row.invoice_count} HĐ
                          </td>
                          <td className="p-3 text-right tabular-nums font-mono font-bold text-teal-700">
                            {row.invoice_liters.toLocaleString('vi-VN')} L
                          </td>
                          <td className="p-3 text-right tabular-nums font-mono text-slate-700">
                            {formatVND(row.invoice_amount)} ₫
                          </td>
                          <td
                            className={`p-3 text-right tabular-nums font-mono font-bold ${
                              row.is_matched
                                ? 'text-emerald-700'
                                : row.diff_liters > 0
                                ? 'text-rose-600'
                                : 'text-amber-600'
                            }`}
                          >
                            {row.diff_liters > 0 ? '+' : ''}
                            {row.diff_liters.toLocaleString('vi-VN')} L
                          </td>
                          <td className="p-3 text-center tabular-nums">
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                                row.is_matched
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-rose-100 text-rose-800'
                              }`}
                            >
                              {row.match_percent}%
                            </span>
                          </td>
                          <td className="p-3 text-center">
                            {row.is_matched ? (
                              <span className="inline-flex items-center gap-1 text-emerald-700 font-bold text-[11px]">
                                <i className="ph ph-check-circle"></i> Khớp 100% NĐ 70
                              </span>
                            ) : (
                              <div className="flex items-center justify-center gap-1.5">
                                <span className="text-rose-700 font-bold text-[11px]">
                                  ⚠️ Bơm chưa xuất HĐ
                                </span>
                                <button
                                  onClick={() => handleAutoCreateSupplementaryInvoice(row)}
                                  className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded text-[11px] font-bold transition-all"
                                >
                                  Lập HĐ Bù
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                      <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                        <td colSpan={2} className="p-3  tracking-wider text-xs">
                          TỔNG CỘNG ĐỐI SOÁT ({pumpInvoiceAuditData.rows.length} CA TRẠM)
                        </td>
                        <td className="p-3 text-right tabular-nums font-bold text-slate-900">
                          {pumpInvoiceAuditData.totalPumpLiters.toLocaleString('vi-VN')} L
                        </td>
                        <td className="p-3 text-right tabular-nums font-bold text-slate-900">
                          {formatVND(pumpInvoiceAuditData.rows.reduce((s, r) => s + Number(r.pump_amount || 0), 0))} ₫
                        </td>
                        <td className="p-3 text-center tabular-nums font-bold text-teal-900">
                          {pumpInvoiceAuditData.totalInvoiceCount} HĐ
                        </td>
                        <td className="p-3 text-right tabular-nums font-bold text-teal-900">
                          {pumpInvoiceAuditData.totalInvoiceLiters.toLocaleString('vi-VN')} L
                        </td>
                        <td className="p-3 text-right tabular-nums font-bold text-slate-900">
                          {formatVND(pumpInvoiceAuditData.rows.reduce((s, r) => s + Number(r.invoice_amount || 0), 0))} ₫
                        </td>
                        <td className="p-3 text-right tabular-nums font-bold text-rose-600">
                          {pumpInvoiceAuditData.totalDiffLiters > 0 ? `+${pumpInvoiceAuditData.totalDiffLiters.toLocaleString('vi-VN')} L` : '0 L'}
                        </td>
                        <td className="p-3 text-center tabular-nums font-bold text-teal-900">
                          {(
                            (pumpInvoiceAuditData.totalInvoiceLiters /
                              Math.max(1, pumpInvoiceAuditData.totalPumpLiters)) *
                            100
                          ).toFixed(1)}%
                        </td>
                        <td className="p-3 text-center text-xs text-slate-500 font-normal italic">
                          Giám sát phát hành HĐĐT NĐ 70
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
          TAB 10: TRUNG TÂM 7 SỔ KẾ TOÁN TT99, DRILL-DOWN & XUẤT BẢN CUỐI NĂM
         ===================================================================== */}
      {activeSubTab === 'TT99_BOOKS' && (
        <div className="space-y-5 print:hidden">
          {/* Thanh Lọc Kỳ & Thanh Công Cụ Xuất Bản (Publishing Toolbar) */}
          <div className="bg-white rounded-[var(--radius-lg)] p-5 border border-slate-100/80-[0_2px_12px_-3px_rgba(15,23,42,0.04)] space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              {/* Chọn loại kỳ báo cáo */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold text-slate-500  tracking-wider">Kỳ Báo Cáo:</span>
                <div className="bg-slate-100/80 p-1 rounded-[var(--radius-md)] inline-flex text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setBookPeriodType('MONTH')}
                    className={`px-3 py-1.5 rounded-lg transition-all ${
                      bookPeriodType === 'MONTH' ? 'bg-white text-[var(--teal)] font-bold' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Tháng
                  </button>
                  <button
                    type="button"
                    onClick={() => setBookPeriodType('QUARTER')}
                    className={`px-3 py-1.5 rounded-lg transition-all ${
                      bookPeriodType === 'QUARTER' ? 'bg-white text-[var(--teal)] font-bold' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Quý
                  </button>
                  <button
                    type="button"
                    onClick={() => setBookPeriodType('YEAR')}
                    className={`px-3 py-1.5 rounded-lg transition-all ${
                      bookPeriodType === 'YEAR' ? 'bg-white text-[var(--teal)] font-bold' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Cả Năm
                  </button>
                  <button
                    type="button"
                    onClick={() => setBookPeriodType('CUSTOM')}
                    className={`px-3 py-1.5 rounded-lg transition-all ${
                      bookPeriodType === 'CUSTOM' ? 'bg-white text-[var(--teal)] font-bold' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Tùy Chọn
                  </button>
                </div>

                {/* Input chi tiết theo loại kỳ */}
                {bookPeriodType === 'MONTH' && (
                  <input
                    type="month"
                    value={bookMonth}
                    onChange={(e) => setBookMonth(e.target.value)}
                    className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-bold text-slate-800"
                  />
                )}

                {bookPeriodType === 'QUARTER' && (
                  <select
                    value={bookQuarter}
                    onChange={(e) => setBookQuarter(e.target.value)}
                    className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-bold text-slate-800"
                  >
                    {[2026, 2027, 2028].map((yr) => (
                      <React.Fragment key={yr}>
                        <option value={`Q1-${yr}`}>Quý I / {yr} (01/01 - 31/03)</option>
                        <option value={`Q2-${yr}`}>Quý II / {yr} (01/04 - 30/06)</option>
                        <option value={`Q3-${yr}`}>Quý III / {yr} (01/07 - 30/09)</option>
                        <option value={`Q4-${yr}`}>Quý IV / {yr} (01/10 - 31/12)</option>
                      </React.Fragment>
                    ))}
                  </select>
                )}

                {bookPeriodType === 'YEAR' && (
                  <select
                    value={bookYear}
                    onChange={(e) => setBookYear(e.target.value)}
                    className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-bold text-slate-800"
                  >
                    <option value="2028">Năm Tài Chính 2028</option>
                    <option value="2027">Năm Tài Chính 2027</option>
                    <option value="2026">Năm Tài Chính 2026</option>
                    <option value="2025">Năm Tài Chính 2025</option>
                  </select>
                )}

                {bookPeriodType === 'CUSTOM' && (
                  <div className="flex items-center gap-1.5 text-xs">
                    <input
                      type="date"
                      value={bookFromDate}
                      onChange={(e) => setBookFromDate(e.target.value)}
                      className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-semibold"
                    />
                    <span className="text-slate-400">→</span>
                    <input
                      type="date"
                      value={bookToDate}
                      onChange={(e) => setBookToDate(e.target.value)}
                      className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-semibold"
                    />
                  </div>
                )}

                {/* Chọn chi nhánh / trạm */}
                <select
                  value={bookStation}
                  onChange={(e) => setBookStation(e.target.value)}
                  className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-bold text-slate-800"
                >
                  <option value="ALL">Toàn Hệ Thống ({companyShortName})</option>
                  {stations.map((s) => {
                    const stCode = s.station_code || s.code || String(s.id);
                    const stName = s.station_name || s.name || stCode;
                    return (
                      <option key={s.id || stCode} value={stCode}>
                        {stCode} - {stName}
                      </option>
                    );
                  })}
                </select>
              </div>

              {/* Nút Xuất Bản (Publishing Actions) */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportAllBooksExcel}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-all"
                  title="Xuất 1 file Excel duy nhất chứa đầy đủ 7 sheets tương ứng 7 cuốn sổ kế toán"
                >
                  <i className="ph ph-file-xls text-sm"></i> Xuất Trọn Bộ Sổ Excel (.xlsx đa Sheet)
                </button>
                <button
                  type="button"
                  onClick={handlePrintBook}
                  className="px-4 py-2 bg-gray-900 hover:bg-gray-800 text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-all"
                  title="In đóng quyển A4 toàn bộ sổ kế toán năm kèm trang bìa và mục lục"
                >
                  <i className="ph ph-printer text-sm"></i> In Đóng Quyển A4 (PDF)
                </button>
              </div>
            </div>

            {/* Điều hướng .soft-segmented cho 7 Cuốn Sổ Kế Toán Chuẩn Mực */}
            <div className="pt-3 border-t border-slate-100">
              <div className="bg-slate-100/80 p-1.5 rounded-[var(--radius-lg)] flex flex-wrap gap-1">
                {[
                  { id: 'CDPS', label: '1. Cân Đối Phát Sinh (S06-DN)', icon: 'ph-scales' },
                  { id: 'NKC', label: '2. Nhật Ký Chung (S03a-DN)', icon: 'ph-books' },
                  { id: 'SO_CAI', label: '3. Sổ Cái Tài Khoản (S03b-DN)', icon: 'ph-notebook' },
                  { id: 'SO_QUY_NH', label: '4. Sổ Quỹ & NH (S07-S08)', icon: 'ph-vault' },
                  { id: 'CONG_NO', label: '5. Sổ Công Nợ (131/331)', icon: 'ph-users-three' },
                  { id: 'NXT_KHO', label: '6. Sổ NXT Kho (S10-DN)', icon: 'ph-package' },
                  { id: 'TSCD_CCDC', label: '7. TSCĐ & CCDC (S09/242)', icon: 'ph-buildings' },
                  { id: 'SO_CHI_TIET_S38', label: '8. Sổ Chi Tiết Đa Năng (S38-DN)', icon: 'ph-list-checks' },
                ].map((book) => (
                  <button
                    key={book.id}
                    type="button"
                    onClick={() => setActiveBookTab(book.id)}
                    className={`px-3 py-2 rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-all ${
                      activeBookTab === book.id
                        ? 'bg-white text-[var(--teal)]'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                    }`}
                  >
                    <i className={`ph ${book.icon}`}></i>
                    <span>{book.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* ===================================================================
              SỔ 1: BẢNG CÂN ĐỐI PHÁT SINH TÀI KHOẢN (MẪU S06-DN)
             =================================================================== */}
          {activeBookTab === 'CDPS' && (
            <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Bảng Cân Đối Số Phát Sinh Tài Khoản (Mẫu số S06-DN - TT 99/2025/TT-BTC)
                  </h3>
                  <div className="text-xs text-slate-500 font-medium">
                    Kỳ: <b>{bookDateRange.label}</b> • Phạm vi: <b>{bookStation === 'ALL' ? 'Toàn công ty' : bookStation}</b>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`px-2.5 py-1 rounded-[var(--radius-sm)] text-xs font-bold border ${
                    Math.abs(bookCdpsTotals.closeDebit - bookCdpsTotals.closeCredit) < 100
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-red-50 text-red-700 border-red-200'
                  }`}>
                    {Math.abs(bookCdpsTotals.closeDebit - bookCdpsTotals.closeCredit) < 100
                      ? '✓ Cân bằng 100% (Nợ = Có)'
                      : `Lệch: ${formatVND(Math.abs(bookCdpsTotals.closeDebit - bookCdpsTotals.closeCredit))} đ`}
                  </span>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600  font-semibold border-b border-slate-200">
                      <th className="px-4 py-3">Số TK</th>
                      <th className="px-4 py-3">Tên Tài Khoản (TT 99/2025)</th>
                      <th className="px-4 py-3 text-right">Dư Nợ ĐK</th>
                      <th className="px-4 py-3 text-right">Dư Có ĐK</th>
                      <th className="px-4 py-3 text-right bg-[var(--teal-soft)]">Phát Sinh Nợ</th>
                      <th className="px-4 py-3 text-right bg-[var(--teal-soft)]">Phát Sinh Có</th>
                      <th className="px-4 py-3 text-right bg-emerald-50/40">Dư Nợ CK</th>
                      <th className="px-4 py-3 text-right bg-emerald-50/40">Dư Có CK</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bookCdpsRows.map((r) => (
                      <tr
                        key={r.code}
                        onClick={() => {
                          setSelectedBookAccount(r.code);
                          setActiveBookTab('SO_CAI');
                        }}
                        className="hover:bg-slate-50/80 cursor-pointer transition-colors"
                        title="Click để tra cứu Sổ Cái tài khoản này"
                      >
                        <td className="px-4 py-2.5 font-mono font-bold text-teal-700">{r.code}</td>
                        <td className="px-4 py-2.5 font-medium text-slate-900">{r.name}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono">{r.initDebit > 0 ? formatVND(r.initDebit) : '-'}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono">{r.initCredit > 0 ? formatVND(r.initCredit) : '-'}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono font-semibold text-[var(--teal)] bg-[var(--teal-soft)]">
                          {r.periodDebit > 0 ? formatVND(r.periodDebit) : '-'}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono font-semibold text-[var(--teal)] bg-[var(--teal-soft)]">
                          {r.periodCredit > 0 ? formatVND(r.periodCredit) : '-'}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-slate-900 bg-emerald-50/20">
                          {r.closeDebit > 0 ? formatVND(r.closeDebit) : '-'}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-slate-900 bg-emerald-50/20">
                          {r.closeCredit > 0 ? formatVND(r.closeCredit) : '-'}
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-slate-900 text-white font-bold">
                      <td colSpan={2} className="px-4 py-3  tracking-wider text-xs">
                        TỔNG CỘNG BẢNG CÂN ĐỐI PHÁT SINH
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">{formatVND(bookCdpsTotals.initDebit)}</td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">{formatVND(bookCdpsTotals.initCredit)}</td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">{formatVND(bookCdpsTotals.periodDebit)}</td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">{formatVND(bookCdpsTotals.periodCredit)}</td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">{formatVND(bookCdpsTotals.closeDebit)}</td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">{formatVND(bookCdpsTotals.closeCredit)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ===================================================================
              SỔ 2: SỔ NHẬT KÝ CHUNG (MẪU S03a-DN)
             =================================================================== */}
          {activeBookTab === 'NKC' && (
            <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Sổ Nhật Ký Chung (Mẫu số S03a-DN - Thông tư 99/2025/TT-BTC)
                  </h3>
                  <div className="text-xs text-slate-500 font-medium">
                    Kỳ: <b>{bookDateRange.label}</b> • {bookFilteredEntries.length} dòng bút toán
                  </div>
                </div>
                <span className="text-xs text-slate-500 font-medium">
                  Tổng phát sinh: <b className="text-slate-900 font-mono font-bold">{formatVND(bookFilteredEntries.reduce((s, e) => s + Number(e.amount || 0), 0))} ₫</b>
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600  font-semibold border-b border-slate-200">
                      <th className="px-4 py-3">Ngày Ghi Sổ</th>
                      <th className="px-4 py-3">Số Chứng Từ (Drill-Down)</th>
                      <th className="px-3 py-3">Trạm</th>
                      <th className="px-4 py-3">Diễn Giải Nghiệp Vụ</th>
                      <th className="px-3 py-3 text-center">TK Nợ</th>
                      <th className="px-3 py-3 text-center">TK Có</th>
                      <th className="px-4 py-3 text-right">Số Tiền (VNĐ)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bookFilteredEntries.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-12 text-center text-slate-400">
                          Không có bút toán nào trong kỳ {bookDateRange.label}
                        </td>
                      </tr>
                    ) : (
                      bookFilteredEntries.map((e) => (
                        <tr key={e.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="px-4 py-2.5 font-mono text-slate-600">{e.entry_date}</td>
                          <td className="px-4 py-2.5">
                            <button
                              type="button"
                              onClick={() => setPreviewVoucherNo(e.voucher_no)}
                              className="font-mono font-bold text-teal-700 hover:text-teal-900 hover:underline flex items-center gap-1"
                              title="Click 1 chạm xem bản in A4 & chứng từ gốc"
                            >
                              <i className="ph ph-file-text text-[11px]"></i>
                              {e.voucher_no}
                            </button>
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[11px]">
                              {e.station_code || 'HSP-CH01'}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-slate-800 font-medium">{e.description}</td>
                          <td className="px-3 py-2.5 text-center font-mono font-bold text-[var(--teal)]">{e.debit_account}</td>
                          <td className="px-3 py-2.5 text-center font-mono font-bold text-emerald-700">{e.credit_account}</td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-slate-900">
                            {formatVND(e.amount)} ₫
                          </td>
                        </tr>
                      ))
                    )}
                    <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                      <td colSpan={6} className="px-4 py-3  tracking-wider text-xs">
                        TỔNG CỘNG PHÁT SINH SỔ NHẬT KÝ CHUNG
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono font-bold text-teal-900">
                        {formatVND(bookFilteredEntries.reduce((s, e) => s + Number(e.amount || 0), 0))} ₫
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ===================================================================
              SỔ 3: SỔ CÁI TÀI KHOẢN (MẪU S03b-DN)
             =================================================================== */}
          {activeBookTab === 'SO_CAI' && (
            <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] overflow-hidden space-y-3">
              <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/50">
                <div>
                  <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                    <span>Sổ Cái Tài Khoản {selectedBookAccount} (Mẫu S03b-DN - TT 99/2025/TT-BTC)</span>
                  </h3>
                  <div className="text-xs text-slate-500 font-medium">
                    Kỳ: <b>{bookDateRange.label}</b> • Dư đầu kỳ:{' '}
                    <b className="text-slate-800 font-mono">
                      {bookSoCaiInitial.isDebitSide
                        ? `${formatVND(bookSoCaiInitial.debit)} ₫ (Dư Nợ)`
                        : `${formatVND(bookSoCaiInitial.credit)} ₫ (Dư Có)`}
                    </b>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-slate-600">Chọn Tài Khoản:</span>
                  <select
                    value={selectedBookAccount}
                    onChange={(e) => setSelectedBookAccount(e.target.value)}
                    className="px-3 py-1.5 bg-white border border-slate-200 rounded-[var(--radius-md)] text-xs font-bold text-slate-800"
                  >
                    {effectiveCdpsAccounts.map((a) => (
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
                    <tr className="bg-slate-50 text-slate-600  font-semibold border-b border-slate-200">
                      <th className="px-4 py-2.5">Ngày Ghi Sổ</th>
                      <th className="px-4 py-2.5">Số Chứng Từ (Drill-Down)</th>
                      <th className="px-4 py-2.5">Diễn Giải Nghiệp Vụ</th>
                      <th className="px-4 py-2.5 text-center">TK Đối Ứng</th>
                      <th className="px-4 py-2.5 text-right">Phát Sinh Nợ</th>
                      <th className="px-4 py-2.5 text-right">Phát Sinh Có</th>
                      <th className="px-4 py-2.5 text-right">Số Dư Lũy Kế</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bookSoCaiRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-12 text-center text-slate-400">
                          Không có phát sinh nào trên tài khoản {selectedBookAccount} trong kỳ này.
                        </td>
                      </tr>
                    ) : (
                      bookSoCaiRows.map((r) => (
                        <tr key={r.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="px-4 py-2.5 font-mono text-slate-600">{r.date}</td>
                          <td className="px-4 py-2.5">
                            <button
                              type="button"
                              onClick={() => setPreviewVoucherNo(r.voucher_no)}
                              className="font-mono font-bold text-teal-700 hover:text-teal-900 hover:underline flex items-center gap-1"
                            >
                              <i className="ph ph-file-text text-[11px]"></i>
                              {r.voucher_no}
                            </button>
                          </td>
                          <td className="px-4 py-2.5 text-slate-800 font-medium">{r.description}</td>
                          <td className="px-4 py-2.5 text-center font-mono font-bold text-slate-700">{r.contra}</td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-mono font-medium text-slate-700">
                            {r.debit > 0 ? `${formatVND(r.debit)} ₫` : '-'}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-mono font-medium text-slate-700">
                            {r.credit > 0 ? `${formatVND(r.credit)} ₫` : '-'}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-slate-900">
                            {formatVND(r.balance)} ₫ ({r.side})
                          </td>
                        </tr>
                      ))
                    )}
                    <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                      <td colSpan={4} className="px-4 py-3  tracking-wider text-xs">
                        TỔNG PHÁT SINH SỔ CÁI TK {selectedBookAccount}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-bold text-teal-900">
                        {formatVND(bookSoCaiTotals.debit)} ₫
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-bold text-teal-900">
                        {formatVND(bookSoCaiTotals.credit)} ₫
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-bold text-teal-900">
                        Dư CK: {formatVND(bookCdpsRows.find((x) => x.code === selectedBookAccount)?.closeDebit || bookCdpsRows.find((x) => x.code === selectedBookAccount)?.closeCredit || 0)} ₫
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ===================================================================
              SỔ 4: SỔ QUỸ TIỀN MẶT & SỔ TIỀN GỬI NGÂN HÀNG (S07-DN & S08-DN)
             =================================================================== */}
          {activeBookTab === 'SO_QUY_NH' && (
            <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] overflow-hidden space-y-3">
              <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/50">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {selectedCashBankBook === '1111'
                      ? 'Sổ Quỹ Tiền Mặt (Mẫu số S07-DN - TK 1111)'
                      : 'Sổ Tiền Gửi Ngân Hàng (Mẫu số S08-DN - TK 1121)'}
                  </h3>
                  <div className="text-xs text-slate-500 font-medium">
                    Kỳ: <b>{bookDateRange.label}</b> • Tồn quỹ đầu kỳ:{' '}
                    <b className="text-slate-800 font-mono font-bold">{formatVND(bookCashBankInitial)} ₫</b>
                  </div>
                </div>

                <div className="bg-slate-100/80 p-1 rounded-[var(--radius-md)] inline-flex text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setSelectedCashBankBook('1111')}
                    className={`px-3 py-1.5 rounded-lg transition-all ${
                      selectedCashBankBook === '1111'
                        ? 'bg-white text-[var(--teal)] font-bold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    💵 Sổ Quỹ Tiền Mặt (1111)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedCashBankBook('1121')}
                    className={`px-3 py-1.5 rounded-lg transition-all ${
                      selectedCashBankBook === '1121'
                        ? 'bg-white text-[var(--teal)] font-bold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    🏦 Sổ Tiền Gửi NH (1121)
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600  font-semibold border-b border-slate-200">
                      <th className="px-4 py-2.5">Ngày</th>
                      <th className="px-4 py-2.5">Số Chứng Từ (Drill-Down)</th>
                      <th className="px-4 py-2.5">Diễn Giải Nghiệp Vụ</th>
                      <th className="px-4 py-2.5 text-center">TK Đối Ứng</th>
                      <th className="px-4 py-2.5 text-right text-emerald-800 bg-emerald-50/30">
                        {selectedCashBankBook === '1111' ? 'Thu Quỹ (Nợ 1111)' : 'Báo Có NH (Nợ 1121)'}
                      </th>
                      <th className="px-4 py-2.5 text-right text-rose-800 bg-rose-50/30">
                        {selectedCashBankBook === '1111' ? 'Chi Quỹ (Có 1111)' : 'Báo Nợ NH (Có 1121)'}
                      </th>
                      <th className="px-4 py-2.5 text-right">Tồn Quỹ / Số Dư</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bookCashBankRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-12 text-center text-slate-400">
                          Không có giao dịch tiền mặt / ngân hàng nào trong kỳ này.
                        </td>
                      </tr>
                    ) : (
                      bookCashBankRows.map((r) => (
                        <tr key={r.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="px-4 py-2.5 font-mono text-slate-600">{r.date}</td>
                          <td className="px-4 py-2.5">
                            <button
                              type="button"
                              onClick={() => setPreviewVoucherNo(r.voucher_no)}
                              className="font-mono font-bold text-teal-700 hover:text-teal-900 hover:underline flex items-center gap-1"
                            >
                              <i className="ph ph-file-text text-[11px]"></i>
                              {r.voucher_no}
                            </button>
                          </td>
                          <td className="px-4 py-2.5 text-slate-800 font-medium">{r.description}</td>
                          <td className="px-4 py-2.5 text-center font-mono font-bold text-slate-700">{r.contra}</td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-emerald-700 bg-emerald-50/20">
                            {r.inAmount > 0 ? `${formatVND(r.inAmount)} ₫` : '-'}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-rose-700 bg-rose-50/20">
                            {r.outAmount > 0 ? `${formatVND(r.outAmount)} ₫` : '-'}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-slate-900">
                            {formatVND(r.runningBalance)} ₫
                          </td>
                        </tr>
                      ))
                    )}
                    <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                      <td colSpan={4} className="px-4 py-3  tracking-wider text-xs">
                        TỔNG CỘNG THU / CHI VÀ TỒN CUỐI KỲ
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-bold text-emerald-700">
                        {formatVND(bookCashBankTotals.in)} ₫
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-bold text-rose-700">
                        {formatVND(bookCashBankTotals.out)} ₫
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-bold text-teal-900">
                        Tồn CK: {formatVND(bookCashBankTotals.closing)} ₫
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ===================================================================
              SỔ 5: SỔ CÔNG NỢ PHẢI THU (131) & PHẢI TRẢ (331)
             =================================================================== */}
          {activeBookTab === 'CONG_NO' && (
            <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] overflow-hidden space-y-3">
              <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/50">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {selectedPartnerSide === '131'
                      ? 'Sổ Tổng Hợp Công Nợ Phải Thu Khách Hàng (Tài khoản 131)'
                      : 'Sổ Tổng Hợp Công Nợ Phải Trả Người Bán (Tài khoản 331)'}
                  </h3>
                  <div className="text-xs text-slate-500 font-medium">
                    Kỳ: <b>{bookDateRange.label}</b> • {bookPartnerSummary.length} đối tác
                  </div>
                </div>

                <div className="bg-slate-100/80 p-1 rounded-[var(--radius-md)] inline-flex text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setSelectedPartnerSide('131')}
                    className={`px-3 py-1.5 rounded-lg transition-all ${
                      selectedPartnerSide === '131'
                        ? 'bg-white text-[var(--teal)] font-bold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    👥 Phải Thu Khách Hàng (131)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedPartnerSide('331')}
                    className={`px-3 py-1.5 rounded-lg transition-all ${
                      selectedPartnerSide === '331'
                        ? 'bg-white text-[var(--teal)] font-bold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    🏭 Phải Trả Người Bán (331)
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600  font-semibold border-b border-slate-200">
                      <th className="px-4 py-3">Mã Đối Tác</th>
                      <th className="px-4 py-3">Tên Khách Hàng / Nhà Cung Cấp</th>
                      <th className="px-3 py-3">Mã Số Thuế</th>
                      <th className="px-4 py-3 text-right">Dư Nợ ĐK</th>
                      <th className="px-4 py-3 text-right">Dư Có ĐK</th>
                      <th className="px-4 py-3 text-right bg-[var(--teal-soft)]">Phát Sinh Nợ</th>
                      <th className="px-4 py-3 text-right bg-[var(--teal-soft)]">Phát Sinh Có</th>
                      <th className="px-4 py-3 text-right bg-emerald-50/40">Dư Nợ CK</th>
                      <th className="px-4 py-3 text-right bg-emerald-50/40">Dư Có CK</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bookPartnerSummary.map((p) => (
                      <tr key={p.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-4 py-2.5 font-mono font-bold text-teal-700">{p.code}</td>
                        <td className="px-4 py-2.5 font-medium text-slate-900">{p.name}</td>
                        <td className="px-3 py-2.5 font-mono text-slate-600">{p.taxCode || '-'}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono">{p.initDebit > 0 ? formatVND(p.initDebit) : '-'}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono">{p.initCredit > 0 ? formatVND(p.initCredit) : '-'}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono font-semibold text-[var(--teal)] bg-[var(--teal-soft)]">
                          {p.psDebit > 0 ? formatVND(p.psDebit) : '-'}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono font-semibold text-[var(--teal)] bg-[var(--teal-soft)]">
                          {p.psCredit > 0 ? formatVND(p.psCredit) : '-'}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-slate-900 bg-emerald-50/20">
                          {p.closeDebit > 0 ? formatVND(p.closeDebit) : '-'}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-slate-900 bg-emerald-50/20">
                          {p.closeCredit > 0 ? formatVND(p.closeCredit) : '-'}
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-slate-900 text-white font-bold">
                      <td colSpan={3} className="px-4 py-3  tracking-wider text-xs">
                        TỔNG CỘNG CÔNG NỢ {selectedPartnerSide === '131' ? 'PHẢI THU (TK 131)' : 'PHẢI TRẢ (TK 331)'}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">
                        {formatVND(bookPartnerSummary.reduce((s, p) => s + Number(p.initDebit || 0), 0))}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">
                        {formatVND(bookPartnerSummary.reduce((s, p) => s + Number(p.initCredit || 0), 0))}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">
                        {formatVND(bookPartnerSummary.reduce((s, p) => s + Number(p.psDebit || 0), 0))}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">
                        {formatVND(bookPartnerSummary.reduce((s, p) => s + Number(p.psCredit || 0), 0))}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">
                        {formatVND(bookPartnerSummary.reduce((s, p) => s + Number(p.closeDebit || 0), 0))}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">
                        {formatVND(bookPartnerSummary.reduce((s, p) => s + Number(p.closeCredit || 0), 0))}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ===================================================================
              SỔ 6: SỔ CHI TIẾT VẬT TƯ, HÀNG HÓA & BÁO CÁO NXT KHO (S10-DN)
             =================================================================== */}
          {activeBookTab === 'NXT_KHO' && (
            <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Báo Cáo Tổng Hợp Nhập - Xuất - Tồn Kho Hàng Hóa (Mẫu S10-DN - TT 99/2025/TT-BTC)
                  </h3>
                  <div className="text-xs text-slate-500 font-medium">
                    Kỳ: <b>{bookDateRange.label}</b> • Hạch toán theo phương pháp Bình Quân Gia Quyền (TK 1561 & 152)
                  </div>
                </div>
                <span className="text-xs text-slate-500 font-medium">
                  Tổng giá trị tồn cuối: <b className="text-slate-900 font-mono font-bold">{formatVND(bookInventoryRows.reduce((s, i) => s + Number(i.closeVal || 0), 0))} ₫</b>
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600  font-semibold border-b border-slate-200">
                      <th className="px-4 py-3">Mã Hàng</th>
                      <th className="px-4 py-3">Tên Mặt Hàng</th>
                      <th className="px-2 py-3 text-center">ĐVT</th>
                      <th className="px-3 py-3 text-right">Tồn ĐK (Lít/Cái)</th>
                      <th className="px-3 py-3 text-right">Tiền Tồn ĐK</th>
                      <th className="px-3 py-3 text-right text-[var(--teal)] bg-[var(--teal-soft)]">Nhập Kỳ Này</th>
                      <th className="px-3 py-3 text-right text-[var(--teal)] bg-[var(--teal-soft)]">Tiền Nhập</th>
                      <th className="px-3 py-3 text-right text-rose-800 bg-rose-50/30">Xuất Bán (Trụ)</th>
                      <th className="px-3 py-3 text-right text-rose-800 bg-rose-50/30">Tiền Xuất (632)</th>
                      <th className="px-3 py-3 text-right text-emerald-800 bg-emerald-50/30">Tồn CK (Lít)</th>
                      <th className="px-4 py-3 text-right text-emerald-800 bg-emerald-50/30">Tiền Tồn CK (1561)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bookInventoryRows.map((item) => (
                      <tr key={item.code} className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-4 py-2.5 font-mono font-bold text-teal-700">{item.code}</td>
                        <td className="px-4 py-2.5 font-medium text-slate-900">{item.name}</td>
                        <td className="px-2 py-2.5 text-center text-slate-500">{item.unit}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums font-mono">{formatVND(item.openQty)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums font-mono">{formatVND(item.openVal)} ₫</td>
                        <td className="px-3 py-2.5 text-right tabular-nums font-mono font-bold text-[var(--teal)] bg-[var(--teal-soft)]">
                          {formatVND(item.inQty)}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums font-mono font-bold text-[var(--teal)] bg-[var(--teal-soft)]">
                          {formatVND(item.inVal)} ₫
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums font-mono font-bold text-rose-700 bg-rose-50/20">
                          {formatVND(item.outQty)}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums font-mono font-bold text-rose-700 bg-rose-50/20">
                          {formatVND(item.outVal)} ₫
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums font-mono font-bold text-emerald-700 bg-emerald-50/20">
                          {formatVND(item.closeQty)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-emerald-700 bg-emerald-50/20">
                          {formatVND(item.closeVal)} ₫
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-slate-900 text-white font-bold">
                      <td colSpan={4} className="px-4 py-3  tracking-wider text-xs">
                        TỔNG CỘNG GIÁ TRỊ NHẬP XUẤT TỒN KHO HÀNG HÓA
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums font-mono">
                        {formatVND(bookInventoryRows.reduce((s, i) => s + Number(i.openVal || 0), 0))} ₫
                      </td>
                      <td className="px-3 py-3"></td>
                      <td className="px-3 py-3 text-right tabular-nums font-mono">
                        {formatVND(bookInventoryRows.reduce((s, i) => s + Number(i.inVal || 0), 0))} ₫
                      </td>
                      <td className="px-3 py-3"></td>
                      <td className="px-3 py-3 text-right tabular-nums font-mono">
                        {formatVND(bookInventoryRows.reduce((s, i) => s + Number(i.outVal || 0), 0))} ₫
                      </td>
                      <td className="px-3 py-3"></td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">
                        {formatVND(bookInventoryRows.reduce((s, i) => s + Number(i.closeVal || 0), 0))} ₫
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ===================================================================
              SỔ 7: SỔ TÀI SẢN CỐ ĐỊNH & PHÂN BỔ CCDC (MẪU S09-DN & TK 242)
             =================================================================== */}
          {activeBookTab === 'TSCD_CCDC' && (
            <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Sổ Tài Sản Cố Định & Bảng Phân Bổ Chi Phí Trả Trước (Mẫu S09-DN & TK 242)
                  </h3>
                  <div className="text-xs text-slate-500 font-medium">
                    Theo dõi nguyên giá, khấu hao lũy kế và phân bổ công cụ dụng cụ theo Thông tư 99/2025/TT-BTC
                  </div>
                </div>
                <span className="text-xs text-slate-500 font-medium">
                  Tổng nguyên giá: <b className="text-slate-900 font-mono font-bold">{formatVND(bookAssetRows.reduce((s, a) => s + Number(a.originalCost || 0), 0))} ₫</b>
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600  font-semibold border-b border-slate-200">
                      <th className="px-4 py-3">Mã Tài Sản / CCDC</th>
                      <th className="px-4 py-3">Tên Tài Sản / Thiết Bị Vận Hành</th>
                      <th className="px-3 py-3">Phân Loại</th>
                      <th className="px-4 py-3">Nơi Sử Dụng (Trạm)</th>
                      <th className="px-4 py-3 text-right">Nguyên Giá (VNĐ)</th>
                      <th className="px-4 py-3 text-right text-rose-800 bg-rose-50/30">Khấu Hao / Phân Bổ Kỳ Này</th>
                      <th className="px-4 py-3 text-right text-emerald-800 bg-emerald-50/30">Giá Trị Còn Lại</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bookAssetRows.map((a) => (
                      <tr key={a.code} className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-4 py-2.5 font-mono font-bold text-teal-700">{a.code}</td>
                        <td className="px-4 py-2.5 font-medium text-slate-900">{a.name}</td>
                        <td className="px-3 py-2.5">
                          <span className={`px-2 py-0.5 rounded font-bold text-[11px] ${
                            String(a.type || '').startsWith('TSCĐ') ? 'bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30' : 'bg-purple-50 text-purple-700 border border-purple-200'
                          }`}>
                            {a.type}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-slate-600">{a.location}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-slate-900">
                          {formatVND(a.originalCost)} ₫
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-rose-700 bg-rose-50/20">
                          {formatVND(a.periodDepr)} ₫
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-emerald-700 bg-emerald-50/20">
                          {formatVND(a.remainVal)} ₫
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-slate-900 text-white font-bold">
                      <td colSpan={4} className="px-4 py-3  tracking-wider text-xs">
                        TỔNG CỘNG TÀI SẢN CỐ ĐỊNH & CÔNG CỤ DỤNG CỤ
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">
                        {formatVND(bookAssetRows.reduce((s, a) => s + Number(a.originalCost || 0), 0))} ₫
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">
                        {formatVND(bookAssetRows.reduce((s, a) => s + Number(a.periodDepr || 0), 0))} ₫
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-mono">
                        {formatVND(bookAssetRows.reduce((s, a) => s + Number(a.remainVal || 0), 0))} ₫
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ===================================================================
              SỔ 8: SỔ CHI TIẾT TÀI KHOẢN ĐA NĂNG (MẪU S38-DN - TT 99/2025/TT-BTC)
             =================================================================== */}
          {activeBookTab === 'SO_CHI_TIET_S38' && (
            <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] overflow-hidden space-y-4">
              <div className="px-6 py-4 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-50/50">
                <div>
                  <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                    <i className="ph ph-list-checks text-teal-600"></i>
                    <span>Sổ Chi Tiết Tài Khoản {selectedS38Account} (Mẫu S38-DN - TT 99/2025/TT-BTC)</span>
                  </h3>
                  <div className="text-xs text-slate-500 font-medium">
                    Kỳ: <b>{bookDateRange.label}</b> • Trạm: <b>{bookStation === 'ALL' ? 'Toàn công ty' : bookStation}</b> • Đối tượng: <b>{s38PartnerFilter === 'ALL' ? 'Tất cả đối tượng' : s38PartnerFilter}</b> • Dư đầu kỳ:{' '}
                    <b className="text-slate-800 font-mono">
                      {s38InitialBalance.isDebitSide
                        ? `${formatVND(s38InitialBalance.debit)} ₫ (Dư Nợ)`
                        : `${formatVND(s38InitialBalance.credit)} ₫ (Dư Có)`}
                    </b>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-slate-600">Đối tượng:</span>
                    <select
                      value={s38PartnerFilter}
                      onChange={(e) => setS38PartnerFilter(e.target.value)}
                      className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-[var(--radius-md)] text-xs font-semibold text-slate-800 max-w-[180px]"
                    >
                      <option value="ALL">Tất cả đối tượng</option>
                      {s38AvailablePartners.map((p) => (
                        <option key={p} value={p}>{p}</option>
                      ))}
                    </select>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-slate-600">Chọn TK:</span>
                    <select
                      value={selectedS38Account}
                      onChange={(e) => {
                        setSelectedS38Account(e.target.value);
                        setS38PartnerFilter('ALL');
                      }}
                      className="px-3 py-1.5 bg-white border border-slate-200 rounded-[var(--radius-md)] text-xs font-bold text-slate-800"
                    >
                      {TT99_CHART_OF_ACCOUNTS.map((a) => (
                        <option key={a.code} value={a.code}>
                          TK {a.code} - {a.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Phím bấm chọn nhanh tài khoản trọng yếu hay bị thanh tra soi */}
              <div className="px-6">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-bold text-slate-500  tracking-wider">Phím chọn nhanh:</span>
                  {[
                    { code: '641', label: '641 (CP Bán hàng)' },
                    { code: '642', label: '642 (CP Quản lý)' },
                    { code: '141', label: '141 (Tạm ứng NV)' },
                    { code: '341', label: '341 (Vay & Nợ thuê TC)' },
                    { code: '1331', label: '1331 (Thuế GTGT khấu trừ)' },
                    { code: '33311', label: '33311 (Thuế GTGT đầu ra)' },
                    { code: '334', label: '334 (Phải trả NLĐ)' },
                    { code: '338', label: '338 (BHXH/KPCĐ)' },
                    { code: '811', label: '811 (CP Khác / B4)' },
                  ].map((quick) => (
                    <button
                      key={quick.code}
                      type="button"
                      onClick={() => {
                        setSelectedS38Account(quick.code);
                        setS38PartnerFilter('ALL');
                      }}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors ${
                        selectedS38Account === quick.code
                          ? 'bg-teal-600 text-white'
                          : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                      }`}
                    >
                      {quick.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Hộp đối chiếu nhanh riêng cho TK 341 (Vay ngân hàng) vs Vốn góp 4111 */}
              {selectedS38Account === '341' && (
                <div className="mx-6 p-4 rounded-[var(--radius-lg)] bg-amber-50/80 border border-amber-200 text-xs text-amber-900 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold flex items-center gap-1.5 text-amber-800 text-sm">
                      <i className="ph ph-shield-warning text-amber-600 text-base"></i>
                      Đối Chiếu Rủi Ro Chi Phí Lãi Vay (TK 341 vs TK 4111) Theo Thông Tư 96/2015/TT-BTC
                    </span>
                    <span className="px-2.5 py-0.5 rounded-[var(--radius-sm)] font-bold text-[11px] bg-amber-200 text-amber-900">
                      Vốn điều lệ đăng ký: 50.000.000.000 ₫
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
                    <div className="bg-white/80 p-2.5 rounded-[var(--radius-md)] border border-amber-100">
                      <div className="text-slate-500 text-[11px]">Vốn thực góp hiện tại (TK 4111):</div>
                      <div className="font-bold text-slate-900 text-sm font-mono">{formatVND(s38CharterCapitalContributed)} ₫</div>
                    </div>
                    <div className="bg-white/80 p-2.5 rounded-[var(--radius-md)] border border-amber-100">
                      <div className="text-slate-500 text-[11px]">Dư nợ vay ngân hàng hiện tại (TK 341):</div>
                      <div className="font-bold text-rose-700 text-sm font-mono">{formatVND(s38LoanBalance341)} ₫</div>
                    </div>
                    <div className="bg-white/80 p-2.5 rounded-[var(--radius-md)] border border-amber-100">
                      <div className="text-slate-500 text-[11px]">Trạng thái khấu trừ chi phí lãi vay:</div>
                      <div className="font-bold text-emerald-700 text-xs">
                        {s38CharterCapitalContributed >= 50000000000 ? '✓ Đủ vốn điều lệ: Lãi vay được trừ 100%' : '⚠ Chưa đủ vốn điều lệ: Loại trừ lãi vay (Chỉ tiêu B4)'}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Bảng chi tiết mẫu S38-DN */}
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600  font-semibold border-b border-slate-200">
                      <th className="px-4 py-2.5">Ngày Ghi Sổ</th>
                      <th className="px-4 py-2.5">Số CT (Drill-Down)</th>
                      <th className="px-4 py-2.5">Đối Tượng / Khách / NV</th>
                      <th className="px-4 py-2.5">Diễn Giải Nghiệp Vụ</th>
                      <th className="px-4 py-2.5 text-center">TK Đối Ứng</th>
                      <th className="px-4 py-2.5 text-right">Phát Sinh Nợ</th>
                      <th className="px-4 py-2.5 text-right">Phát Sinh Có</th>
                      <th className="px-4 py-2.5 text-right">Số Dư Lũy Kế</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {/* Dòng Số dư đầu kỳ */}
                    <tr className="bg-slate-50/60 font-semibold text-slate-700">
                      <td className="px-4 py-2 font-mono">{bookDateRange.start}</td>
                      <td className="px-4 py-2 font-mono text-slate-400">-</td>
                      <td className="px-4 py-2 text-slate-500">-</td>
                      <td className="px-4 py-2 font-bold italic text-slate-800">Số dư đầu kỳ báo cáo</td>
                      <td className="px-4 py-2 text-center text-slate-400">-</td>
                      <td className="px-4 py-2 text-right tabular-nums font-mono">
                        {s38InitialBalance.isDebitSide ? `${formatVND(s38InitialBalance.debit)} ₫` : '-'}
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums font-mono">
                        {!s38InitialBalance.isDebitSide ? `${formatVND(s38InitialBalance.credit)} ₫` : '-'}
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums font-mono font-bold text-teal-800">
                        {formatVND(s38InitialBalance.balance)} ₫
                      </td>
                    </tr>

                    {s38Rows.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-8 text-center text-slate-400 italic">
                          Không có phát sinh nghiệp vụ nào cho tài khoản {selectedS38Account} trong kỳ này.
                        </td>
                      </tr>
                    ) : (
                      s38Rows.map((r) => (
                        <tr key={r.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="px-4 py-2.5 font-mono">{r.date}</td>
                          <td className="px-4 py-2.5 font-mono font-bold text-teal-700">
                            <button
                              type="button"
                              onClick={() => setPreviewVoucherNo(r.voucher_no)}
                              className="hover:underline hover:text-teal-900 cursor-pointer font-mono"
                              title="Bấm mở xem & in chứng từ gốc A4"
                            >
                              {r.voucher_no}
                            </button>
                          </td>
                          <td className="px-4 py-2.5 text-slate-700 font-medium">
                            {r.partner_name || r.partner_id || '-'}
                          </td>
                          <td className="px-4 py-2.5 font-medium text-slate-800 max-w-md">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span>{r.description}</span>
                              {r.is_b4 && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold">
                                  B4
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-center font-mono font-bold text-slate-600 bg-slate-50/50">
                            {r.contra}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-mono font-semibold text-slate-900">
                            {r.debit > 0 ? `${formatVND(r.debit)} ₫` : '-'}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-mono font-semibold text-slate-900">
                            {r.credit > 0 ? `${formatVND(r.credit)} ₫` : '-'}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-mono font-bold text-slate-900 bg-slate-50/30">
                            {formatVND(r.runningBalance)} ₫
                          </td>
                        </tr>
                      ))
                    )}

                    {/* Dòng Tổng cộng phát sinh & Dư cuối kỳ */}
                    <tr className="bg-slate-100 font-bold text-slate-900 border-t-2 border-slate-300">
                      <td colSpan={5} className="px-4 py-2.5  tracking-wider text-xs">
                        CỘNG PHÁT SINH KỲ NÀY ({s38Rows.length} bút toán)
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums font-mono text-teal-800">
                        {formatVND(s38Totals.debit)} ₫
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums font-mono text-emerald-800">
                        {formatVND(s38Totals.credit)} ₫
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums font-mono">-</td>
                    </tr>
                    <tr className="bg-teal-900 text-white font-bold">
                      <td colSpan={5} className="px-4 py-2.5  tracking-wider text-xs">
                        SỐ DƯ CUỐI KỲ BÁO CÁO (MẪU S38-DN)
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums font-mono">
                        {s38FinalBalance.isDebitSide ? `${formatVND(s38FinalBalance.balance)} ₫` : '-'}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums font-mono">
                        {!s38FinalBalance.isDebitSide ? `${formatVND(s38FinalBalance.balance)} ₫` : '-'}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums font-mono font-extrabold text-amber-300">
                        {formatVND(s38FinalBalance.balance)} ₫
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          KHUNG IN ĐÓNG QUYỂN A4 TOÀN BỘ SỔ KẾ TOÁN (@media print)
         ===================================================================== */}
      {isBookPrintMode && (
        <div id="book-print-container" className="hidden print:block font-serif text-black p-6 space-y-8">
          {/* TRANG 1: TRANG BÌA SỔ KẾ TOÁN */}
          <div className="book-page-break flex flex-col justify-between h-[255mm] border-4 border-double border-black p-10 text-center">
            <div>
              <p className="font-bold  tracking-wider text-base">{companyLegalName}</p>
              <p className="text-xs font-sans mt-1">Mã số thuế: {companyTaxCode}</p>
              <p className="text-xs font-sans">Địa chỉ: {companyAddress}</p>
            </div>

            <div className="my-auto space-y-4">
              <div className="text-xs  tracking-widest text-slate-700 font-sans">BỘ TÀI CHÍNH • THÔNG TƯ 99/2025/TT-BTC</div>
              <h1 className="text-3xl font-black  tracking-wide">BỘ SỔ KẾ TOÁN TÀI CHÍNH</h1>
              <div className="h-0.5 w-32 bg-black mx-auto my-3"></div>
              <p className="text-lg font-bold">NIÊN ĐỘ KẾ TOÁN: NĂM 2026</p>
              <p className="text-sm italic">Áp dụng Chế độ Kế toán Doanh nghiệp theo Thông tư số 99/2025/TT-BTC</p>
              <p className="text-xs font-sans mt-2">Phạm vi: {bookStation === 'ALL' ? 'Toàn bộ Trụ sở chính & Hệ thống Cửa hàng bán lẻ' : `Chi nhánh ${bookStation}`}</p>
            </div>

            <div className="grid grid-cols-2 text-sm pt-8 border-t border-black break-inside-avoid">
              <div>
                <p className="font-bold ">KẾ TOÁN TRƯỞNG</p>
                <p className="italic text-xs">(Ký, ghi rõ họ tên)</p>
                <div className="h-24" />
              </div>
              <div>
                <p className="font-bold ">GIÁM ĐỐC</p>
                <p className="italic text-xs">(Ký, họ tên, đóng dấu)</p>
                <div className="h-24" />
              </div>
            </div>
          </div>

          {/* TRANG 2: MỤC LỤC BỘ SỔ KẾ TOÁN */}
          <div className="book-page-break p-8 space-y-6">
            <div className="text-center">
              <h2 className="text-2xl font-bold  tracking-wide">MỤC LỤC SỔ KẾ TOÁN</h2>
              <p className="text-xs italic mt-1">Hệ thống sổ kế toán chính thức ban hành theo Thông tư 99/2025/TT-BTC</p>
            </div>

            <div className="space-y-4 pt-6 text-sm">
              <div className="flex justify-between border-b border-dotted border-black pb-1">
                <span><b>Phần 1:</b> Bảng Cân Đối Số Phát Sinh Tài Khoản (Mẫu số S06-DN)</span>
                <span className="font-mono">Trang 03</span>
              </div>
              <div className="flex justify-between border-b border-dotted border-black pb-1">
                <span><b>Phần 2:</b> Sổ Nhật Ký Chung (Mẫu số S03a-DN)</span>
                <span className="font-mono">Trang 04</span>
              </div>
              <div className="flex justify-between border-b border-dotted border-black pb-1">
                <span><b>Phần 3:</b> Sổ Cái Tài Khoản Tổng Hợp (Mẫu số S03b-DN)</span>
                <span className="font-mono">Trang 05</span>
              </div>
              <div className="flex justify-between border-b border-dotted border-black pb-1">
                <span><b>Phần 4:</b> Sổ Quỹ Tiền Mặt (S07-DN) & Sổ Tiền Gửi Ngân Hàng (S08-DN)</span>
                <span className="font-mono">Trang 06</span>
              </div>
              <div className="flex justify-between border-b border-dotted border-black pb-1">
                <span><b>Phần 5:</b> Bảng Tổng Hợp Công Nợ Phải Thu (131) & Phải Trả (331)</span>
                <span className="font-mono">Trang 07</span>
              </div>
              <div className="flex justify-between border-b border-dotted border-black pb-1">
                <span><b>Phần 6:</b> Báo Cáo Nhập - Xuất - Tồn Kho Vật Tư Hàng Hóa (Mẫu số S10-DN)</span>
                <span className="font-mono">Trang 08</span>
              </div>
              <div className="flex justify-between border-b border-dotted border-black pb-1">
                <span><b>Phần 7:</b> Sổ Tài Sản Cố Định (S09-DN) & Bảng Phân Bổ CCDC (TK 242)</span>
                <span className="font-mono">Trang 09</span>
              </div>
            </div>
          </div>

          {/* TRANG 3: BẢNG CĐPS IN A4 */}
          <div className="book-page-break p-4 space-y-4">
            <PrintCompanyHeader />
            <div className="text-center">
              <h2 className="text-lg font-bold ">BẢNG CÂN ĐỐI SỐ PHÁT SINH TÀI KHOẢN</h2>
              <p className="text-xs italic">(Mẫu số S06-DN - Ban hành theo TT số 99/2025/TT-BTC)</p>
              <p className="text-xs font-bold mt-1">Kỳ báo cáo: {bookDateRange.label}</p>
            </div>
            <table className="w-full text-left border-collapse text-[10pt] border border-black">
              <thead>
                <tr className="border-b border-black text-center font-bold">
                  <th className="p-1.5 border-r border-black">Số TK</th>
                  <th className="p-1.5 border-r border-black">Tên Tài Khoản</th>
                  <th className="p-1.5 border-r border-black text-right">Dư Nợ ĐK</th>
                  <th className="p-1.5 border-r border-black text-right">Dư Có ĐK</th>
                  <th className="p-1.5 border-r border-black text-right">PS Nợ</th>
                  <th className="p-1.5 border-r border-black text-right">PS Có</th>
                  <th className="p-1.5 border-r border-black text-right">Dư Nợ CK</th>
                  <th className="p-1.5 text-right">Dư Có CK</th>
                </tr>
              </thead>
              <tbody>
                {bookCdpsRows.filter((r) => r.hasActivity).map((r) => (
                  <tr key={r.code} className="border-b border-black/50">
                    <td className="p-1 border-r border-black font-bold font-mono text-center">{r.code}</td>
                    <td className="p-1 border-r border-black">{r.name}</td>
                    <td className="p-1 border-r border-black text-right font-mono">{r.initDebit > 0 ? formatVND(r.initDebit) : '-'}</td>
                    <td className="p-1 border-r border-black text-right font-mono">{r.initCredit > 0 ? formatVND(r.initCredit) : '-'}</td>
                    <td className="p-1 border-r border-black text-right font-mono">{r.periodDebit > 0 ? formatVND(r.periodDebit) : '-'}</td>
                    <td className="p-1 border-r border-black text-right font-mono">{r.periodCredit > 0 ? formatVND(r.periodCredit) : '-'}</td>
                    <td className="p-1 border-r border-black text-right font-mono">{r.closeDebit > 0 ? formatVND(r.closeDebit) : '-'}</td>
                    <td className="p-1 text-right font-mono">{r.closeCredit > 0 ? formatVND(r.closeCredit) : '-'}</td>
                  </tr>
                ))}
                <tr className="font-bold border-t-2 border-black bg-slate-100">
                  <td colSpan={2} className="p-1.5 border-r border-black  text-center">TỔNG CỘNG</td>
                  <td className="p-1.5 border-r border-black text-right font-mono">{formatVND(bookCdpsTotals.initDebit)}</td>
                  <td className="p-1.5 border-r border-black text-right font-mono">{formatVND(bookCdpsTotals.initCredit)}</td>
                  <td className="p-1.5 border-r border-black text-right font-mono">{formatVND(bookCdpsTotals.periodDebit)}</td>
                  <td className="p-1.5 border-r border-black text-right font-mono">{formatVND(bookCdpsTotals.periodCredit)}</td>
                  <td className="p-1.5 border-r border-black text-right font-mono">{formatVND(bookCdpsTotals.closeDebit)}</td>
                  <td className="p-1.5 text-right font-mono">{formatVND(bookCdpsTotals.closeCredit)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* MODAL IN TỜ KHAI THUẾ 01/GTGT KHỔ A4 (GIẤY TRẮNG MỰC ĐEN — TỰ ĐỘNG TT 80/2021 HOẶC TT 89/2026) */}
      {showVatA4Modal && typeof document !== 'undefined' && createPortal(
        <div
          id="vat01-print-portal"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowVatA4Modal(false);
          }}
          className="fixed inset-0 z-[200] overflow-y-auto bg-slate-900/60 p-4 sm:p-6 flex flex-col items-center justify-start print:static print:inset-auto print:bg-white print:p-0 print:block"
        >
          <style>{`
            @media print {
              @page { size: A4 portrait; margin: 0; }
              body > *:not(#vat01-print-portal) { display: none !important; }
              #vat01-print-portal, #vat01-print-portal * { visibility: visible !important; }
              #vat01-print-portal {
                position: static !important;
                display: block !important;
                background: #ffffff !important;
                padding: 0 !important;
                margin: 0 !important;
                overflow: visible !important;
              }
              #vat01-print-root {
                width: 210mm !important;
                margin: 0 !important;
                box-shadow: none !important;
                border: none !important;
              }
            }
          `}</style>
          <div className="shrink-0 sticky top-0 z-20 w-full max-w-[210mm] bg-white rounded-[var(--radius-md)] border border-slate-200 shadow-md px-4 py-2.5 mb-3 flex items-center justify-between gap-2 print:hidden">
            <div className="flex items-center gap-2 min-w-0">
              <i className="ph ph-printer text-[var(--teal)] text-lg"></i>
              <h3 className="font-bold text-slate-900 text-sm truncate">
                Xem Trước Bản In Tờ Khai Thuế GTGT (Mẫu 01/GTGT — {vatCircularMeta.shortLabel})
              </h3>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button type="button" variant="primary" size="sm" icon="ph-printer" onClick={() => window.print()}>
                In Tờ Khai (A4)
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={() => setShowVatA4Modal(false)}>
                Đóng
              </Button>
            </div>
          </div>

          <div
            id="vat01-print-root"
            className="legal-a4-doc shrink-0 bg-white text-black border border-slate-300 shadow-sm print:border-none print:shadow-none"
            style={{
              width: '210mm',
              minHeight: '296mm',
              padding: '15mm 15mm 15mm 20mm',
              boxSizing: 'border-box',
              fontFamily: "'Times New Roman', Times, 'Liberation Serif', serif",
              fontSize: '11.5pt',
              lineHeight: '1.4',
            }}
          >
            {/* Quốc hiệu - Tiêu ngữ + Mẫu số 01/GTGT chuẩn TT 80/2021 hoặc TT 89/2026 */}
            <div className="flex justify-between items-start gap-4 border-b border-black pb-3 mb-4 break-inside-avoid">
              <div className="flex-1 min-w-0 text-center">
                <div className="legal-motto-title text-[10.5pt]">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
                <div className="legal-motto-sub text-[11.5pt] mt-0.5">Độc lập - Tự do - Hạnh phúc</div>
              </div>
              <div className="shrink-0 text-center border border-black px-3 py-1.5" style={{ width: '64mm' }}>
                <div className="font-bold text-[10.5pt]">Mẫu số: 01/GTGT</div>
                <div className="italic text-[8.5pt] leading-tight mt-0.5">
                  (Ban hành kèm theo {vatCircularMeta.fullCitation})
                </div>
              </div>
            </div>

            <div className="text-center space-y-1 mb-5">
              <h2 className="text-[15pt] font-bold uppercase text-black leading-tight">
                TỜ KHAI THUẾ GIÁ TRỊ GIA TĂNG
              </h2>
              <p className="text-[10.5pt] italic">
                (Áp dụng đối với người nộp thuế tính thuế theo phương pháp khấu trừ)
              </p>
              <p className="text-[11pt] font-bold text-black pt-1">
                Kỳ tính thuế: {vatPeriodType === 'QUARTER' ? vatQuarter : `Tháng ${taxPeriod.split('-')[1]} năm ${taxPeriod.split('-')[0]}`}
              </p>
            </div>

            {/* Thông tin đơn vị */}
            <table className="w-full border-collapse text-[11pt] mb-4">
              <tbody>
                <tr>
                  <td className="w-[30%] py-0.5 font-bold whitespace-nowrap">[01] Tên người nộp thuế:</td>
                  <td className="py-0.5 font-bold uppercase">{companyLegalName}</td>
                </tr>
                <tr>
                  <td className="py-0.5 font-bold whitespace-nowrap">[02] Mã số thuế:</td>
                  <td className="py-0.5 font-bold">{companyTaxCode}</td>
                </tr>
                <tr>
                  <td className="py-0.5 font-bold whitespace-nowrap">[03] Địa chỉ:</td>
                  <td className="py-0.5">{companyAddress}</td>
                </tr>
                <tr>
                  <td className="py-0.5 font-bold whitespace-nowrap">[04] Ngành nghề kinh doanh:</td>
                  <td className="py-0.5">Bán buôn, bán lẻ xăng dầu và mỡ nhờn</td>
                </tr>
              </tbody>
            </table>

            {/* Bảng kê chỉ tiêu — 100% giấy trắng mực đen chuẩn văn bản nhà nước */}
            <table className="legal-table border border-black text-[10.5pt] mb-6">
              <thead>
                <tr>
                  <th className="p-2 border border-black text-center w-[7%]">STT</th>
                  <th className="p-2 border border-black text-center">Chỉ tiêu tờ khai</th>
                  <th className="p-2 border border-black text-center w-[10%]">Mã</th>
                  <th className="p-2 border border-black text-center w-[22%]">Giá trị HHDV (VNĐ)</th>
                  <th className="p-2 border border-black text-center w-[21%]">Thuế GTGT (VNĐ)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="p-1.5 text-center border border-black">1</td>
                  <td className="p-1.5 border border-black">Không phát sinh hoạt động mua, bán trong kỳ</td>
                  <td className="p-1.5 text-center font-bold border border-black">[21]</td>
                  <td className="p-1.5 text-right border border-black">—</td>
                  <td className="p-1.5 text-right border border-black">—</td>
                </tr>
                <tr>
                  <td className="p-1.5 text-center border border-black">2</td>
                  <td className="p-1.5 border border-black">Thuế GTGT còn được khấu trừ kỳ trước chuyển sang</td>
                  <td className="p-1.5 text-center font-bold border border-black">[22]</td>
                  <td className="p-1.5 text-right border border-black">—</td>
                  <td className="p-1.5 border border-black legal-num font-bold">{formatVND(vatReturnSummary.box22)}</td>
                </tr>
                <tr className="font-bold">
                  <td className="p-1.5 text-center border border-black">3</td>
                  <td className="p-1.5 border border-black uppercase" colSpan={4}>
                    A. HÀNG HÓA, DỊCH VỤ MUA VÀO TRONG KỲ
                  </td>
                </tr>
                <tr>
                  <td className="p-1.5 text-center border border-black"></td>
                  <td className="p-1.5 pl-4 border border-black">Giá trị của hàng hóa, dịch vụ mua vào</td>
                  <td className="p-1.5 text-center font-bold border border-black">[23]</td>
                  <td className="p-1.5 border border-black legal-num font-bold">{formatVND(vatReturnSummary.box23)}</td>
                  <td className="p-1.5 text-right border border-black">—</td>
                </tr>
                <tr>
                  <td className="p-1.5 text-center border border-black"></td>
                  <td className="p-1.5 pl-4 border border-black">Thuế GTGT của hàng hóa, dịch vụ mua vào</td>
                  <td className="p-1.5 text-center font-bold border border-black">[24]</td>
                  <td className="p-1.5 text-right border border-black">—</td>
                  <td className="p-1.5 border border-black legal-num font-bold">{formatVND(vatReturnSummary.box24)}</td>
                </tr>
                <tr className="font-bold">
                  <td className="p-1.5 text-center border border-black"></td>
                  <td className="p-1.5 pl-4 border border-black">Tổng số thuế GTGT được khấu trừ kỳ này</td>
                  <td className="p-1.5 text-center border border-black">[25]</td>
                  <td className="p-1.5 text-right border border-black">—</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(vatReturnSummary.box25)}</td>
                </tr>
                <tr className="font-bold">
                  <td className="p-1.5 text-center border border-black">4</td>
                  <td className="p-1.5 border border-black uppercase" colSpan={4}>
                    B. HÀNG HÓA, DỊCH VỤ BÁN RA TRONG KỲ
                  </td>
                </tr>
                <tr>
                  <td className="p-1.5 text-center border border-black"></td>
                  <td className="p-1.5 pl-4 border border-black">Hàng hóa, dịch vụ bán ra không chịu thuế (KCT)</td>
                  <td className="p-1.5 text-center font-bold border border-black">[26]</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(vatReturnSummary.box26)}</td>
                  <td className="p-1.5 text-right border border-black">—</td>
                </tr>
                <tr>
                  <td className="p-1.5 text-center border border-black"></td>
                  <td className="p-1.5 pl-4 border border-black">Hàng hóa, dịch vụ bán ra chịu thuế suất 0%</td>
                  <td className="p-1.5 text-center font-bold border border-black">[27]</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(vatReturnSummary.box27)}</td>
                  <td className="p-1.5 text-right border border-black">—</td>
                </tr>
                <tr>
                  <td className="p-1.5 text-center border border-black"></td>
                  <td className="p-1.5 pl-4 border border-black">Hàng hóa, dịch vụ bán ra chịu thuế suất 5%</td>
                  <td className="p-1.5 text-center font-bold border border-black">[28]/[29]</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(vatReturnSummary.box28)}</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(vatReturnSummary.box29)}</td>
                </tr>
                <tr>
                  <td className="p-1.5 text-center border border-black"></td>
                  <td className="p-1.5 pl-4 border border-black">Hàng hóa, dịch vụ bán ra chịu thuế suất 8%</td>
                  <td className="p-1.5 text-center font-bold border border-black">[30]/[31]</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(vatReturnSummary.box30)}</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(vatReturnSummary.box31)}</td>
                </tr>
                <tr>
                  <td className="p-1.5 text-center border border-black"></td>
                  <td className="p-1.5 pl-4 border border-black font-bold">Hàng hóa, dịch vụ bán ra chịu thuế suất 10% (Xăng dầu)</td>
                  <td className="p-1.5 text-center font-bold border border-black">[32]/[33]</td>
                  <td className="p-1.5 border border-black legal-num font-bold">{formatVND(vatReturnSummary.box32)}</td>
                  <td className="p-1.5 border border-black legal-num font-bold">{formatVND(vatReturnSummary.box33)}</td>
                </tr>
                <tr>
                  <td className="p-1.5 text-center border border-black"></td>
                  <td className="p-1.5 pl-4 border border-black">Hàng hóa, dịch vụ bán ra không phải kê khai, tính nộp thuế GTGT</td>
                  <td className="p-1.5 text-center font-bold border border-black">[32a]</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(vatReturnSummary.box32a)}</td>
                  <td className="p-1.5 text-right border border-black">—</td>
                </tr>
                {vatCircularMeta.code === 'TT89' && (
                  <tr>
                    <td className="p-1.5 text-center border border-black"></td>
                    <td className="p-1.5 pl-4 border border-black">Hàng hóa, dịch vụ không tính vào giá tính thuế GTGT</td>
                    <td className="p-1.5 text-center font-bold border border-black">[32b]</td>
                    <td className="p-1.5 border border-black legal-num">{formatVND(vatReturnSummary.box32b || 0)}</td>
                    <td className="p-1.5 text-right border border-black">—</td>
                  </tr>
                )}
                <tr className="font-bold">
                  <td className="p-1.5 text-center border border-black"></td>
                  <td className="p-1.5 border border-black uppercase">Tổng doanh thu và thuế GTGT hàng hóa, dịch vụ bán ra</td>
                  <td className="p-1.5 text-center border border-black">[34]/[35]</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(vatReturnSummary.box34)}</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(vatReturnSummary.box35)}</td>
                </tr>
                {vatCircularMeta.code === 'TT89' && (
                  <tr>
                    <td className="p-1.5 text-center border border-black"></td>
                    <td className="p-1.5 pl-4 border border-black">Hàng hóa, dịch vụ không thuộc phạm vi điều chỉnh của pháp luật thuế GTGT</td>
                    <td className="p-1.5 text-center font-bold border border-black">[34a]</td>
                    <td className="p-1.5 border border-black legal-num">{formatVND(vatReturnSummary.box34a || 0)}</td>
                    <td className="p-1.5 text-right border border-black">—</td>
                  </tr>
                )}
                <tr className="font-bold">
                  <td className="p-1.5 text-center border border-black">5</td>
                  <td className="p-1.5 border border-black uppercase" colSpan={4}>
                    C. NGHĨA VỤ THUẾ GIÁ TRỊ GIA TĂNG PHÁT SINH
                  </td>
                </tr>
                <tr>
                  <td className="p-1.5 text-center border border-black"></td>
                  <td className="p-1.5 pl-4 border border-black">Thuế GTGT phát sinh trong kỳ ([35] − [25])</td>
                  <td className="p-1.5 text-center font-bold border border-black">[36]</td>
                  <td className="p-1.5 text-right border border-black">—</td>
                  <td className="p-1.5 border border-black legal-num font-bold">{formatVND(vatReturnSummary.box36)}</td>
                </tr>
                <tr className="font-bold">
                  <td className="p-2 text-center border border-black">6</td>
                  <td className="p-2 border border-black">Thuế GTGT còn phải nộp trong kỳ ([36] − [22])</td>
                  <td className="p-2 text-center border border-black">[40]</td>
                  <td className="p-2 text-right border border-black">—</td>
                  <td className="p-2 border border-black legal-num">{formatVND(vatReturnSummary.box40)}</td>
                </tr>
                <tr className="font-bold">
                  <td className="p-2 text-center border border-black">7</td>
                  <td className="p-2 border border-black">Thuế GTGT còn được khấu trừ chuyển kỳ sau ([22] − [36])</td>
                  <td className="p-2 text-center border border-black">[43]</td>
                  <td className="p-2 text-right border border-black">—</td>
                  <td className="p-2 border border-black legal-num">{formatVND(vatReturnSummary.box43)}</td>
                </tr>
              </tbody>
            </table>

            {/* Chữ ký 3 bên */}
            <div className="signature-block grid grid-cols-3 gap-6 text-center mt-8 pt-2">
              <div className="space-y-0.5">
                <p className="font-bold uppercase text-[10.5pt]">NGƯỜI LẬP BIỂU</p>
                <p className="text-[9.5pt] italic">(Ký, ghi rõ họ tên)</p>
                <div className="h-24" />
              </div>
              <div className="space-y-0.5">
                <p className="font-bold uppercase text-[10.5pt]">KẾ TOÁN TRƯỞNG</p>
                <p className="text-[9.5pt] italic">(Ký, ghi rõ họ tên)</p>
                <div className="h-24" />
              </div>
              <div className="space-y-0.5">
                <p className="font-bold uppercase text-[10.5pt]">NGƯỜI ĐẠI DIỆN PHÁP LUẬT</p>
                <p className="text-[9.5pt] italic">(Ký, ghi rõ họ tên và đóng dấu)</p>
                <div className="h-24" />
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* MODAL IN TỜ KHAI THUẾ TNCN (05/KK-TNCN) & TẠM TÍNH TNDN (03/TNDN) — GIẤY TRẮNG MỰC ĐEN */}
      {showPitCitA4Modal && typeof document !== 'undefined' && createPortal(
        <div
          id="pitcit-print-portal"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowPitCitA4Modal(false);
          }}
          className="fixed inset-0 z-[200] overflow-y-auto bg-slate-900/60 p-4 sm:p-6 flex flex-col items-center justify-start print:static print:inset-auto print:bg-white print:p-0 print:block"
        >
          <style>{`
            @media print {
              @page { size: A4 portrait; margin: 0; }
              body > *:not(#pitcit-print-portal) { display: none !important; }
              #pitcit-print-portal, #pitcit-print-portal * { visibility: visible !important; }
              #pitcit-print-portal {
                position: static !important;
                display: block !important;
                background: #ffffff !important;
                padding: 0 !important;
                margin: 0 !important;
                overflow: visible !important;
              }
              #pitcit-print-root {
                width: 210mm !important;
                margin: 0 !important;
                box-shadow: none !important;
                border: none !important;
              }
            }
          `}</style>
          <div className="shrink-0 sticky top-0 z-20 w-full max-w-[210mm] bg-white rounded-[var(--radius-md)] border border-slate-200 shadow-md px-4 py-2.5 mb-3 flex items-center justify-between gap-2 print:hidden">
            <div className="flex items-center gap-2 min-w-0">
              <i className="ph ph-printer text-[var(--teal)] text-lg"></i>
              <h3 className="font-bold text-slate-900 text-sm truncate">
                Xem Trước Bản In Tờ Khai Thuế TNCN (05/KK-TNCN) &amp; TNDN (03/TNDN) — {pitCitCircularMeta.shortLabel}
              </h3>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button type="button" variant="primary" size="sm" icon="ph-printer" onClick={() => window.print()}>
                In Tờ Khai (A4)
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={() => setShowPitCitA4Modal(false)}>
                Đóng
              </Button>
            </div>
          </div>

          <div
            id="pitcit-print-root"
            className="legal-a4-doc shrink-0 bg-white text-black border border-slate-300 shadow-sm print:border-none print:shadow-none"
            style={{
              width: '210mm',
              minHeight: '296mm',
              padding: '15mm 15mm 15mm 20mm',
              boxSizing: 'border-box',
              fontFamily: "'Times New Roman', Times, 'Liberation Serif', serif",
              fontSize: '11.5pt',
              lineHeight: '1.42',
            }}
          >
            <div className="flex justify-between items-start gap-4 border-b border-black pb-3 mb-4 break-inside-avoid">
              <div className="flex-1 min-w-0 text-center">
                <div className="legal-motto-title text-[10.5pt]">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
                <div className="legal-motto-sub text-[11.5pt] mt-0.5">Độc lập - Tự do - Hạnh phúc</div>
              </div>
              <div className="shrink-0 text-center border border-black px-3 py-1.5" style={{ width: '66mm' }}>
                <div className="font-bold text-[10pt]">Mẫu: 05/KK-TNCN &amp; 03/TNDN</div>
                <div className="italic text-[8.5pt] leading-tight mt-0.5">
                  (Ban hành kèm theo {pitCitCircularMeta.fullCitation})
                </div>
              </div>
            </div>

            <div className="text-center space-y-1 mb-4">
              <h2 className="text-[14.5pt] font-bold uppercase text-black leading-tight">
                BẢNG TỔNG HỢP KÊ KHAI THUẾ TNCN &amp; TẠM TÍNH THUẾ TNDN
              </h2>
              <p className="text-[11pt] font-bold text-black">
                Kỳ tính thuế: Tháng {taxPeriod.split('-')[1]} năm {taxPeriod.split('-')[0]}
              </p>
            </div>

            <table className="w-full border-collapse text-[11pt] mb-4">
              <tbody>
                <tr>
                  <td className="w-[28%] py-0.5 font-bold whitespace-nowrap">Tên người nộp thuế:</td>
                  <td className="py-0.5 font-bold uppercase">{companyLegalName}</td>
                </tr>
                <tr>
                  <td className="py-0.5 font-bold whitespace-nowrap">Mã số thuế:</td>
                  <td className="py-0.5 font-bold">{companyTaxCode}</td>
                </tr>
                <tr>
                  <td className="py-0.5 font-bold whitespace-nowrap">Địa chỉ:</td>
                  <td className="py-0.5">{companyAddress}</td>
                </tr>
              </tbody>
            </table>

            <p className="font-bold uppercase text-[11pt] mb-1.5">
              I. TỜ KHAI KHẤU TRỪ THUẾ THU NHẬP CÁ NHÂN (MẪU SỐ 05/KK-TNCN)
            </p>
            <table className="legal-table border border-black text-[10.5pt] mb-5">
              <thead>
                <tr>
                  <th className="p-2 border border-black text-center w-[8%]">STT</th>
                  <th className="p-2 border border-black text-left">Chỉ tiêu</th>
                  <th className="p-2 border border-black text-center w-[12%]">Mã</th>
                  <th className="p-2 border border-black text-right w-[28%]">Giá trị</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="p-1.5 text-center border border-black">1</td>
                  <td className="p-1.5 border border-black">Tổng số người lao động hưởng lương</td>
                  <td className="p-1.5 text-center border border-black">[21]</td>
                  <td className="p-1.5 border border-black legal-num font-bold">{payrollRecords.length} người</td>
                </tr>
                <tr>
                  <td className="p-1.5 text-center border border-black">2</td>
                  <td className="p-1.5 border border-black">Tổng thu nhập chịu thuế trả cho cá nhân</td>
                  <td className="p-1.5 text-center border border-black">[22]</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(pitAndCitSummary.totalGrossPaid)}</td>
                </tr>
                <tr>
                  <td className="p-1.5 text-center border border-black">3</td>
                  <td className="p-1.5 border border-black">Tổng thu nhập tính thuế sau giảm trừ gia cảnh</td>
                  <td className="p-1.5 text-center border border-black">[27]</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(pitAndCitSummary.totalTaxableIncome)}</td>
                </tr>
                <tr className="font-bold">
                  <td className="p-1.5 text-center border border-black">4</td>
                  <td className="p-1.5 border border-black">Tổng số thuế TNCN đã khấu trừ phải nộp (TK 3335)</td>
                  <td className="p-1.5 text-center border border-black">[32]</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(pitAndCitSummary.totalPitWithheld)}</td>
                </tr>
              </tbody>
            </table>

            <p className="font-bold uppercase text-[11pt] mb-1.5">
              II. BẢNG TẠM TÍNH THUẾ THU NHẬP DOANH NGHIỆP (MẪU SỐ 03/TNDN — THUẾ SUẤT 20%)
            </p>
            <table className="legal-table border border-black text-[10.5pt] mb-6">
              <thead>
                <tr>
                  <th className="p-2 border border-black text-center w-[8%]">STT</th>
                  <th className="p-2 border border-black text-left">Chỉ tiêu</th>
                  <th className="p-2 border border-black text-center w-[12%]">Mã</th>
                  <th className="p-2 border border-black text-right w-[28%]">Số tiền (VNĐ)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="p-1.5 text-center border border-black">1</td>
                  <td className="p-1.5 border border-black">Tổng doanh thu bán hàng và hoạt động tài chính</td>
                  <td className="p-1.5 text-center border border-black">[A1-DT]</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(pitAndCitSummary.rev)}</td>
                </tr>
                <tr>
                  <td className="p-1.5 text-center border border-black">2</td>
                  <td className="p-1.5 border border-black">Tổng chi phí kế toán phát sinh trong kỳ</td>
                  <td className="p-1.5 text-center border border-black">[A1-CP]</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(pitAndCitSummary.exp)}</td>
                </tr>
                <tr className="font-bold">
                  <td className="p-1.5 text-center border border-black">3</td>
                  <td className="p-1.5 border border-black">Lợi nhuận kế toán trước thuế TNDN</td>
                  <td className="p-1.5 text-center border border-black">[A1]</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(pitAndCitSummary.profitBeforeTax)}</td>
                </tr>
                <tr>
                  <td className="p-1.5 text-center border border-black">4</td>
                  <td className="p-1.5 border border-black">Các khoản chi không được trừ khi xác định thu nhập chịu thuế</td>
                  <td className="p-1.5 text-center border border-black">[B4]</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(pitAndCitSummary.nonDeductibleExpenseB4)}</td>
                </tr>
                <tr className="font-bold">
                  <td className="p-1.5 text-center border border-black">5</td>
                  <td className="p-1.5 border border-black">Thu nhập chịu thuế TNDN tạm tính ([A1] + [B4])</td>
                  <td className="p-1.5 text-center border border-black">[B14]</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(pitAndCitSummary.taxableProfit)}</td>
                </tr>
                <tr className="font-bold">
                  <td className="p-1.5 text-center border border-black">6</td>
                  <td className="p-1.5 border border-black">Thuế TNDN tạm nộp (20%)</td>
                  <td className="p-1.5 text-center border border-black">[C4]</td>
                  <td className="p-1.5 border border-black legal-num">{formatVND(pitAndCitSummary.estimatedCit20Pct)}</td>
                </tr>
              </tbody>
            </table>

            <div className="signature-block grid grid-cols-3 gap-6 text-center mt-8 pt-2">
              <div className="space-y-0.5">
                <p className="font-bold uppercase text-[10.5pt]">NGƯỜI LẬP BIỂU</p>
                <p className="text-[9.5pt] italic">(Ký, ghi rõ họ tên)</p>
                <div className="h-24" />
              </div>
              <div className="space-y-0.5">
                <p className="font-bold uppercase text-[10.5pt]">KẾ TOÁN TRƯỞNG</p>
                <p className="text-[9.5pt] italic">(Ký, ghi rõ họ tên)</p>
                <div className="h-24" />
              </div>
              <div className="space-y-0.5">
                <p className="font-bold uppercase text-[10.5pt]">NGƯỜI ĐẠI DIỆN PHÁP LUẬT</p>
                <p className="text-[9.5pt] italic">(Ký, ghi rõ họ tên và đóng dấu)</p>
                <div className="h-24" />
              </div>
            </div>
          </div>
        </div>,
        document.body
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

      {/* MODAL DRILL-DOWN 1 CHẠM XEM CHỨNG TỪ GỐC */}
      <VoucherPreviewModal
        isOpen={Boolean(previewVoucherNo)}
        voucherNo={previewVoucherNo}
        onClose={() => setPreviewVoucherNo(null)}
      />
    </div>
  );
}
