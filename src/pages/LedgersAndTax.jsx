import React, { useState, useMemo, useCallback , useEffect} from 'react';
import * as XLSX from 'xlsx';
import { useAuth } from '../contexts/AuthContext';
import { exportExcelWithAudit, canExportReport, buildExportFooterText } from '../services/exportService';
import PrintCompanyHeader from '../components/PrintCompanyHeader';
import VoucherPreviewModal from '../components/VoucherPreviewModal';
import CurrencyInput from '../components/CurrencyInput';
import GdtInvoiceHub from '../components/GdtInvoiceHub';
import { fetchTrialBalanceAndTaxSummary } from '../services/reportService';
import { isSupabaseMode } from '../utils/dataMode';
import { Badge, Button } from '../components/ui/IndustrialUI';
import {
  downloadMInvoiceTemplate,
  downloadBankStatementTemplate,
} from '../utils/excelTemplateGenerator';
import { matchFuelItem } from '../utils/fuelMatcher';
import { parseSupplierFuelXmlInvoice } from '../utils/xmlInvoiceParser';
import {
  parseBankStatementFile,
  downloadStatementTemplateCSV,
  STANDARD_TEST_BANK_STATEMENTS,
  matchBankStatementRow,
} from '../utils/bankStatementReconcileEngine';
import { getTodayVN, getLastDayOfMonth } from '../utils/vnDate';
import {
  computeAccountBalance,
  computePartnerBalances,
  getMonthDateRange,
} from '../utils/periodBalanceEngine';
import { getEffectiveChartOfAccounts } from '../utils/tt99CustomAccounts';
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
        return pending;
      }
    } catch (err) { /* ignore */ }
    return isSupabaseMode() ? 'GDT_HUB' : 'TRIAL_BALANCE';
  });
  const [serverTaxSummary, setServerTaxSummary] = useState(null);
  const [serverTaxLoading, setServerTaxLoading] = useState(false);
  const [selectedLedgerAcc, setSelectedLedgerAcc] = useState('1121');
  const [selectedCustomerId, setSelectedCustomerId] = useState('ALL');
  const [taxPeriod, setTaxPeriod] = useState('2026-11');
  const [xmlStatusBanner, setXmlStatusBanner] = useState('');
  const [uiErrorBanner, setUiErrorBanner] = useState('');
  const [confirmDialog, setConfirmDialog] = useState(null);
  const notifyUiError = (msg) => {
    setUiErrorBanner(msg || 'Có lỗi xảy ra.');
    setTimeout(() => setUiErrorBanner(''), 7000);
  };
  const [cogsResult, setCogsResult] = useState(null);

  useEffect(() => {
    if (!isSupabaseMode() || !taxPeriod || !/^\d{4}-\d{2}$/.test(taxPeriod)) return;
    let cancelled = false;
    setServerTaxLoading(true);
    const range = getMonthDateRange(taxPeriod);
    fetchTrialBalanceAndTaxSummary({ periodFrom: range.fromDate, periodTo: range.toDate })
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
  }, [taxPeriod, activeSubTab]);

  // State Tờ khai thuế 01/GTGT (HTKK - NOTE 4)
  const [vatPeriodType, setVatPeriodType] = useState('MONTH'); // 'MONTH' | 'QUARTER'
  const [vatQuarter, setVatQuarter] = useState('Q4-2026');
  const [vatBox22Override, setVatBox22Override] = useState(null);
  const [isEditingBox22, setIsEditingBox22] = useState(false);
  const [showVatA4Modal, setShowVatA4Modal] = useState(false);

  // State Drill-Down 1 chạm xem chứng từ gốc
  const [previewVoucherNo, setPreviewVoucherNo] = useState(null);

  // State Sub-Tab 10: Sổ Sách TT99 & Xuất Bản Cuối Năm
  const [activeBookTab, setActiveBookTab] = useState('CDPS'); // CDPS | NKC | SO_CAI | SO_QUY_NH | CONG_NO | NXT_KHO | TSCD_CCDC | SO_CHI_TIET_S38

  // State Sổ Chi Tiết Đa Năng Mẫu S38-DN
  const [selectedS38Account, setSelectedS38Account] = useState('641');
  const [s38PartnerFilter, setS38PartnerFilter] = useState('ALL');

  // State Quản lý Hóa đơn Đầu vào & Chi phí Mua ngoài
  const [pinvMonth, setPinvMonth] = useState('2026-11');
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
  const [bookPeriodType, setBookPeriodType] = useState('MONTH'); // MONTH | QUARTER | YEAR | CUSTOM
  const [bookMonth, setBookMonth] = useState('2026-11');
  const [bookQuarter, setBookQuarter] = useState('Q4-2026');
  const [bookYear, setBookYear] = useState('2026');
  const [bookFromDate, setBookFromDate] = useState('2026-11-01');
  const [bookToDate, setBookToDate] = useState('2026-11-30');
  const [bookStation, setBookStation] = useState('ALL');
  const [selectedBookAccount, setSelectedBookAccount] = useState('1111');
  const [selectedCashBankBook, setSelectedCashBankBook] = useState('1111'); // 1111 (S07) | 1121 (S08)
  const [selectedPartnerSide, setSelectedPartnerSide] = useState('131'); // 131 | 331
  const [isBookPrintMode, setIsBookPrintMode] = useState(false);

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

  // State Đồng Bộ HĐĐT Bán Ra M-Invoice (Mục 9)
  const [minvoiceFromDate, setMinvoiceFromDate] = useState('2026-11-12');
  const [minvoiceToDate, setMinvoiceToDate] = useState('2026-11-12');
  const [selectedSerials, setSelectedSerials] = useState(() => {
    const list = systemConfig?.mInvoiceConfig?.serialMappings || [];
    const active = list.filter((s) => s.status === 'ACTIVE_EGAS').map((s) => s.serial);
    return active.length > 0 ? active : ['1C26THS'];
  });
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
      } else {
        await new Promise((r) => setTimeout(r, 600));
        pulled = generateSandboxMInvoiceData(minvoiceFromDate, minvoiceToDate, selectedSerials);
      }

      setLocalStagedInvoices(pulled);
      setMinvoiceBanner(
        `✓ Đã kéo thành công ${pulled.length} hóa đơn từ Cổng M-Invoice (${mode === 'LIVE' ? 'LIVE Edge Function' : 'SANDBOX Mô phỏng'}). Vui lòng xem trước phân tầng và bấm "Lưu & Hạch toán Doanh thu TT99".`
      );
    } catch (err) {
      console.error(err);
      const fallback = generateSandboxMInvoiceData(minvoiceFromDate, minvoiceToDate, selectedSerials);
      setLocalStagedInvoices(fallback);
      setMinvoiceBanner(
        `⚠️ Cổng M-Invoice LIVE chưa phản hồi, hệ thống đã chuyển sang dữ liệu SANDBOX (${fallback.length} hóa đơn) để bạn tiếp tục kiểm thử.`
      );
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

        const imported = rows.map((r, idx) => {
          const serial = String(r['Ký hiệu'] || r['Ký hiệu HĐ'] || r['Serial'] || selectedSerials[0] || '1C26THS').trim();
          const invoiceNo = String(r['Số hóa đơn'] || r['Số HĐ'] || r['InvoiceNo'] || r['Số'] || (idx + 1)).padStart(7, '0');
          const invoiceDate = normalizeExcelDate(r['Ngày hóa đơn'] || r['Ngày HĐ'] || r['InvoiceDate'] || minvoiceFromDate);
          const buyer = String(r['Tên người mua'] || r['Tên đơn vị'] || r['Khách hàng'] || 'Khách lẻ vãng lai').trim();
          const taxCode = String(r['Mã số thuế'] || r['MST'] || r['TaxCode'] || '').trim();
          const itemName = String(r['Tên hàng hóa, dịch vụ'] || r['Tên hàng hóa'] || r['Hàng hóa'] || 'Xăng E10 RON 95-III').trim();
          const qty = Number(r['Số lượng'] || r['Quantity'] || 0);
          const price = Number(r['Đơn giá'] || r['UnitPrice'] || 0);
          const preTax = Number(r['Tiền hàng chưa thuế'] || r['Tiền chưa thuế'] || r['Thành tiền'] || (qty * price) || 0);
          const vat = Number(r['Tiền thuế GTGT'] || r['Thuế GTGT'] || (preTax * 0.1) || 0);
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
    const cust = creditCustomers.find((c) => Number(c.id) === Number(targetCustId));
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
      station_id: quickCustForm.station_id || 1,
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
    const baseList = getEffectiveChartOfAccounts(systemConfig);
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
  }, [systemConfig, openingBalances, allJournalEntries]);

  // 1. Bảng Cân Đối Số Phát Sinh (Mẫu S06-DN)
  const trialBalanceRows = useMemo(() => {
    const openList = extractOpeningAccountsList(openingBalances);
    const entries = Array.isArray(allJournalEntries) ? allJournalEntries : [];
    return effectiveCdpsAccounts.map((acc) => {
      const obDebit = openList
        .filter((o) => normalizeAccountForCdps(o.account_code || o.accountCode || o.code) === acc.code)
        .reduce((s, o) => s + Number(o.opening_debit ?? o.debitOpening ?? o.initial_debit ?? 0), 0);
      const obCredit = openList
        .filter((o) => normalizeAccountForCdps(o.account_code || o.accountCode || o.code) === acc.code)
        .reduce((s, o) => s + Number(o.opening_credit ?? o.creditOpening ?? o.initial_credit ?? 0), 0);

      const netOpen = obDebit - obCredit;
      const initDebit = netOpen > 0 ? netOpen : 0;
      const initCredit = netOpen < 0 ? -netOpen : 0;

      const periodDebit = entries
        .filter((je) => normalizeAccountForCdps(je.debit_account) === acc.code)
        .reduce((s, je) => s + Number(je.amount || 0), 0);
      const periodCredit = entries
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
  }, [effectiveCdpsAccounts, openingBalances, allJournalEntries]);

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
    const accInfo = trialBalanceRows.find((r) => r.code === targetAcc) || trialBalanceRows[0];
    const entries = allJournalEntries
      .filter((je) => normalizeAccountForCdps(je.debit_account) === targetAcc || normalizeAccountForCdps(je.credit_account) === targetAcc)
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
  }, [trialBalanceRows, allJournalEntries, selectedLedgerAcc]);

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

    // Tập hợp danh mục tài khoản không được trừ theo TT99_CHART_OF_ACCOUNTS (is_tax_deductible === false: 6358, 6428, 8118)
    const nonDeductibleCodes = new Set(
      TT99_CHART_OF_ACCOUNTS.filter((acc) => acc.is_tax_deductible === false).map((acc) => acc.code)
    );
    ['6358', '6428', '8118'].forEach((c) => nonDeductibleCodes.add(c));

    // Bảng kê Chỉ tiêu B4: Tự động gom toàn bộ phát sinh của các tài khoản có is_tax_deductible === false hoặc bút toán is_tax_valid === false hoặc cờ tax_non_deductible
    const b4Entries = periodEntries.filter(
      (e) => nonDeductibleCodes.has(e.debit_account) || e.is_tax_valid === false || e.tax_non_deductible === true
    );
    const nonDeductibleExpenseB4 = b4Entries.reduce((s, e) => s + Number(e.amount || 0), 0);

    const deductibleExp = periodEntries
      .filter(
        (e) =>
          ['632', '641', '642', '6351'].includes(e.debit_account) &&
          !nonDeductibleCodes.has(e.debit_account) &&
          e.is_tax_valid !== false
      )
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

  // Kiểm tra bảng lương tháng 11/2026 đã chi tiền qua NH/Tiền mặt hay chưa (chỉ khớp bút toán Nợ 334 / Có 111x hoặc 112x, không tính nhầm khấu trừ BHXH/TNCN)
  const isPayrollMonthAlreadyPaid = useMemo(() => {
    return (allJournalEntries || []).some(
      (je) =>
        je.debit_account === '334' &&
        (je.credit_account?.startsWith('111') || je.credit_account?.startsWith('112')) &&
        (je.description?.includes('2026-11') ||
          je.description?.includes('tháng 11') ||
          je.description?.includes('T11') ||
          je.description?.includes('#UNC-LUONG'))
    );
  }, [allJournalEntries]);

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

  // Nạp 14 giao dịch sao kê mẫu chuẩn Tháng 11/2026 (Khớp sao_ke_acb_11_2026.xlsx)
  const handleLoadSampleStatement = () => {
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
        suggestedDebit: item.suggestedDebit,
        suggestedCredit: item.suggestedCredit,
      },
      erpRecord: item.erpRecord,
      matchType: item.matchType,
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

    // Khử trùng lặp giữa Hóa đơn XML đầu vào và Hóa đơn Mua vào (P1-2)
    const getInvoiceKey = (inv) => {
      if (inv.unique_key) return inv.unique_key;
      const taxCode = inv.seller_tax_code || '';
      const serial = inv.serial || inv.invoice_symbol || '';
      const no = inv.invoice_no || inv.invoice_number || '';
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

    const unifiedInboundInvoices = Array.from(deduplicatedInvoicesMap.values());

    // [23] Giá trị của HHDV mua vào
    const box23 = unifiedInboundInvoices.reduce((s, inv) => s + Number(inv.pre_tax_amount || 0), 0);

    // [24] Thuế GTGT của HHDV mua vào
    const box24 = unifiedInboundInvoices.reduce((s, inv) => s + Number(inv.vat_amount || 0), 0);

    // [25] Tổng số thuế GTGT được khấu trừ kỳ này (loại trừ các HĐ vat_deductible === false)
    const box25 = unifiedInboundInvoices
      .filter((inv) => inv.vat_deductible !== false)
      .reduce((s, inv) => s + Number(inv.vat_amount || 0), 0);

    // Hàng hóa, dịch vụ Bán ra trong kỳ (chuẩn hóa chỉ tiêu [26] đến [33])
    const validSales = (Array.isArray(salesInvoices) ? salesInvoices : []).filter(
      (inv) =>
        isDateInTaxPeriod(inv.invoice_date) &&
        inv.invoice_status !== 'CANCELLED' &&
        inv.status !== 'CANCELLED' &&
        inv.invoice_status !== 'REPLACED'
    );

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

    // [34] Tổng doanh thu hàng hóa, dịch vụ bán ra
    const box34 = box26 + box27 + box28 + box30 + box32 + (box32a || 0);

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
    shiftLogs,
    allJournalEntries,
    vatBox22Override,
    isDateInTaxPeriod,
  ]);

  const handleExportVatExcel = async () => {
    const periodLabel = vatPeriodType === 'QUARTER' ? vatQuarter : taxPeriod;
    const wb = XLSX.utils.book_new();

    const vatRows = [
      ['BẢNG TỔNG HỢP TỜ KHAI THUẾ GTGT (MẪU 01/GTGT - NẠP HTKK)'],
      ['Kỳ kê khai:', periodLabel, 'Đơn vị nộp:', 'CÔNG TY TNHH MTV XĂNG DẦU HÀ SƠN'],
      ['Mã số thuế:', '0102030405', 'Ngày lập:', new Date().toLocaleDateString('vi-VN')],
      [],
      ['Chỉ Tiêu Tờ Khai 01/GTGT', 'Mã Chỉ Tiêu', 'Giá Trị HHDV (VNĐ)', 'Thuế GTGT (VNĐ)', 'Căn Cứ Hạch Toán / Ghi Chú'],
      ['Không phát sinh hoạt động mua, bán trong kỳ', '[21]', '', '', 'Không'],
      ['Thuế GTGT còn được khấu trừ kỳ trước chuyển sang', '[22]', '', vatReturnSummary.box22, 'Dư Nợ đầu kỳ TK 1331'],
      ['Giá trị của HHDV mua vào trong kỳ', '[23]', vatReturnSummary.box23, '', 'Hóa đơn mua vào & XML'],
      ['Thuế GTGT của HHDV mua vào trong kỳ', '[24]', '', vatReturnSummary.box24, 'Tổng thuế GTGT hóa đơn mua'],
      ['Tổng số thuế GTGT được khấu trừ kỳ này', '[25]', '', vatReturnSummary.box25, 'Hóa đơn đủ điều kiện khấu trừ'],
      ['Hàng hóa, dịch vụ bán ra không chịu thuế (KCT)', '[26]', vatReturnSummary.box26, '', 'HHDV không chịu thuế'],
      ['Hàng hóa, dịch vụ bán ra chịu thuế suất 0%', '[27]', vatReturnSummary.box27, '', 'HHDV xuất khẩu thuế 0%'],
      ['Hàng hóa, dịch vụ bán ra chịu thuế suất 5%', '[28]', vatReturnSummary.box28, '', 'Doanh thu 5%'],
      ['Thuế GTGT của HHDV bán ra chịu thuế suất 5%', '[29]', '', vatReturnSummary.box29, 'Thuế GTGT 5%'],
      ['Hàng hóa, dịch vụ bán ra chịu thuế suất 8%', '[30]', vatReturnSummary.box30, '', 'Doanh thu 8% (NQ 43)'],
      ['Thuế GTGT của HHDV bán ra chịu thuế suất 8%', '[31]', '', vatReturnSummary.box31, 'Thuế GTGT 8%'],
      ['Hàng hóa, dịch vụ bán ra chịu thuế suất 10%', '[32]', vatReturnSummary.box32, '', 'Doanh thu 10% (Xăng dầu)'],
      ['Thuế GTGT của HHDV bán ra chịu thuế suất 10%', '[33]', '', vatReturnSummary.box33, 'Thuế GTGT 10%'],
      ['Hàng hóa, dịch vụ bán ra không tính thuế (KKKNT)', '[32a]', vatReturnSummary.box32a, '', 'HHDV không phải tính nộp thuế'],
      ['Tổng doanh thu hàng hóa, dịch vụ bán ra', '[34]', vatReturnSummary.box34, '', '[26]+[27]+[28]+[30]+[32]+[32a]'],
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
      `"HHDV ban ra khong tinh thue (KKKNT)",[32a],${vatReturnSummary.box32a},`,
      `"Tong doanh thu HHDV ban ra",[34],${vatReturnSummary.box34},`,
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
      if (bookQuarter === 'Q1-2026') return { start: '2026-01-01', end: '2026-03-31', label: 'Quý I/2026' };
      if (bookQuarter === 'Q2-2026') return { start: '2026-04-01', end: '2026-06-30', label: 'Quý II/2026' };
      if (bookQuarter === 'Q3-2026') return { start: '2026-07-01', end: '2026-09-30', label: 'Quý III/2026' };
      return { start: '2026-10-01', end: '2026-12-31', label: 'Quý IV/2026' };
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

  const bookFilteredEntries = useMemo(() => {
    const list = Array.isArray(allJournalEntries) ? allJournalEntries : [];
    return list
      .filter((e) => {
        const d = e.entry_date || '';
        if (d < bookDateRange.start || d > bookDateRange.end) return false;
        if (bookStation !== 'ALL' && e.station_code && e.station_code !== bookStation) return false;
        return true;
      })
      .sort((a, b) => (a.entry_date || '').localeCompare(b.entry_date || '') || (a.id || 0) - (b.id || 0));
  }, [allJournalEntries, bookDateRange, bookStation]);

  const { bookCdpsRows, bookCdpsTotals } = useMemo(() => {
    const openList = extractOpeningAccountsList(openingBalances);

    const priorEntries = (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter((e) => {
      const d = e.entry_date || '';
      if (d >= bookDateRange.start) return false;
      if (bookStation !== 'ALL' && e.station_code && e.station_code !== bookStation) return false;
      return true;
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
  }, [effectiveCdpsAccounts, openingBalances, allJournalEntries, bookDateRange, bookStation, bookFilteredEntries]);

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
    const partnerMap = computePartnerBalances(
      bookDateRange.start,
      bookDateRange.end,
      openingBalances,
      allJournalEntries,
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
  }, [selectedPartnerSide, creditCustomers, partners, openingBalances, allJournalEntries, bookDateRange]);

  const bookInventoryRows = useMemo(() => {
    // Tổng hợp danh mục hàng hóa thật từ openingBalances.inventory + systemConfig.fuelCategories + itemsCatalog + tankDeliveries (0 tồn đầu kỳ ảo)
    const itemMap = new Map();
    const openInvList = Array.isArray(openingBalances?.inventory) ? openingBalances.inventory : [];
    openInvList.forEach((inv) => {
      const code = String(inv.item_code || inv.fuel_type || inv.code || '').trim();
      if (!code) return;
      const qty = Number(inv.opening_qty ?? inv.qty ?? 0);
      const val = Number(inv.opening_value ?? inv.value ?? 0);
      const unitCost = Number(inv.unit_cost || 0) || (qty > 0 ? Math.round(val / qty) : 0);
      const existing = itemMap.get(code);
      if (existing) {
        const nextQty = existing.openQty + qty;
        const nextVal = Math.round(existing.openQty * existing.unitCost) + (val || Math.round(qty * unitCost));
        existing.openQty = nextQty;
        existing.unitCost = nextQty > 0 ? Math.round(nextVal / nextQty) : existing.unitCost;
      } else {
        itemMap.set(code, {
          code,
          name: inv.item_name || inv.fuel_name || code,
          unit: inv.unit || 'Lít',
          openQty: qty,
          unitCost,
        });
      }
    });

    const fuelCats = Array.isArray(systemConfig?.fuelCategories) ? systemConfig.fuelCategories : [];
    fuelCats.forEach((fc) => {
      const code = String(fc.code || fc.id || '').trim();
      if (!code || itemMap.has(code)) return;
      itemMap.set(code, {
        code,
        name: fc.name || code,
        unit: fc.unit || 'Lít',
        openQty: Number(fc.opening_qty || 0),
        unitCost: Number(fc.opening_unit_cost || 0),
      });
    });

    (itemsCatalog || []).forEach((it) => {
      const code = String(it.code || it.item_code || '').trim();
      if (!code || itemMap.has(code)) return;
      itemMap.set(code, {
        code,
        name: it.name || it.item_name || code,
        unit: it.unit || 'Cái',
        openQty: Number(it.opening_qty || 0),
        unitCost: Number(it.unit_cost || it.cost_price || 0),
      });
    });

    (tankDeliveries || []).forEach((td) => {
      const code = String(td.item_code || td.fuel_type || '').trim();
      if (!code || itemMap.has(code)) return;
      itemMap.set(code, {
        code,
        name: td.fuel_name || code,
        unit: 'Lít',
        openQty: 0,
        unitCost: Number(td.liters) > 0 ? Math.round(Number(td.amount || 0) / Number(td.liters)) : 0,
      });
    });

    return Array.from(itemMap.values()).map((item) => {
      const openVal = Math.round(item.openQty * item.unitCost);
      const matchCode = (raw) =>
        raw === item.code ||
        (item.code === 'DO_0001S' && raw === 'DO-0001S') ||
        (item.code === 'DO-0001S' && raw === 'DO_0001S');

      const matchedDeliveries = (tankDeliveries || []).filter(
        (td) => matchCode(td.item_code || td.fuel_type) || (td.fuel_name && td.fuel_name === item.name)
      );
      const inLiters = matchedDeliveries.reduce((s, td) => s + Number(td.liters || 0), 0);
      const inVal = matchedDeliveries.reduce((s, td) => s + Number(td.amount || 0), 0);

      const outLiters = (shiftLogs || []).reduce((s, sh) => {
        const v = (sh.pump_meters || [])
          .filter((pm) => matchCode(pm.fuel_type || pm.item_code))
          .reduce((ps, pm) => ps + Number(pm.liters_sold || 0), 0);
        return s + v;
      }, 0);

      const avgUnitCost =
        item.openQty + inLiters > 0
          ? Math.round((openVal + inVal) / (item.openQty + inLiters))
          : item.unitCost;
      const outVal = Math.round(outLiters * avgUnitCost);
      const closeQty = item.openQty + inLiters - outLiters;
      const closeVal = openVal + inVal - outVal;

      return {
        code: item.code,
        name: item.name,
        unit: item.unit,
        openQty: item.openQty,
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
    });
  }, [openingBalances, systemConfig?.fuelCategories, itemsCatalog, tankDeliveries, shiftLogs]);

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

  // Danh sách đối tượng có phát sinh cho tài khoản S38 đã chọn
  const s38AvailablePartners = useMemo(() => {
    const list = Array.isArray(allJournalEntries) ? allJournalEntries : [];
    const set = new Set();
    list.forEach((e) => {
      if (e.debit_account === selectedS38Account || e.credit_account === selectedS38Account) {
        if (e.partner_name) set.add(e.partner_name);
        else if (e.partner_id) set.add(e.partner_id);
      }
    });
    return Array.from(set).sort();
  }, [allJournalEntries, selectedS38Account]);

  // Số dư đầu kỳ cho Sổ Chi Tiết S38
  const s38InitialBalance = useMemo(() => {
    const openList = extractOpeningAccountsList(openingBalances);
    const targetAcc = normalizeAccountForCdps(selectedS38Account);
    const matched = openList.filter(
      (o) => normalizeAccountForCdps(o.account_code || o.accountCode || o.code) === targetAcc
    );
    const d = matched.reduce((s, o) => s + Number(o.opening_debit ?? o.debitOpening ?? 0), 0);
    const c = matched.reduce((s, o) => s + Number(o.opening_credit ?? o.creditOpening ?? 0), 0);
    const isDebitSide = ['1', '2', '6', '8'].some((prefix) => targetAcc.startsWith(prefix));
    const balance = isDebitSide ? Math.max(0, d - c) : Math.max(0, c - d);
    return { debit: d, credit: c, balance, isDebitSide };
  }, [openingBalances, selectedS38Account]);

  // Các dòng nghiệp vụ phát sinh của Sổ S38-DN
  const s38Rows = useMemo(() => {
    const list = Array.isArray(allJournalEntries) ? allJournalEntries : [];
    const isDebitNormal = ['1', '2', '6', '8'].some((prefix) => selectedS38Account.startsWith(prefix));

    const filtered = list.filter((e) => {
      const d = e.entry_date || '';
      if (d < bookDateRange.start || d > bookDateRange.end) return false;
      if (bookStation !== 'ALL' && e.station_code !== bookStation) return false;
      if (s38PartnerFilter !== 'ALL') {
        const p = e.partner_name || e.partner_id || '';
        if (p !== s38PartnerFilter) return false;
      }
      return e.debit_account === selectedS38Account || e.credit_account === selectedS38Account;
    }).sort((a, b) => (a.entry_date || '').localeCompare(b.entry_date || ''));

    let currentBalance = s38InitialBalance.balance;

    return filtered.map((e) => {
      const isDebit = e.debit_account === selectedS38Account;
      const psDebit = isDebit ? Number(e.amount || 0) : 0;
      const psCredit = !isDebit ? Number(e.amount || 0) : 0;
      const contra = isDebit ? e.credit_account : e.debit_account;

      if (isDebitNormal) {
        currentBalance += psDebit - psCredit;
      } else {
        currentBalance += psCredit - psDebit;
      }

      return {
        id: e.id,
        date: e.entry_date,
        voucher_no: e.voucher_no,
        partner_name: e.partner_name,
        partner_id: e.partner_id,
        description: e.description,
        contra,
        debit: psDebit,
        credit: psCredit,
        runningBalance: currentBalance,
        is_b4: Boolean(e.tax_non_deductible || e.is_tax_valid === false),
      };
    });
  }, [allJournalEntries, selectedS38Account, bookDateRange, bookStation, s38PartnerFilter, s38InitialBalance]);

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
  const handleSavePinvForm = () => {
    if (!pinvForm.serial || !pinvForm.invoice_no || !pinvForm.seller_tax_code) {
      notifyUiError('Vui lòng điền đầy đủ Ký hiệu, Số hóa đơn và Mã số thuế người bán.');
      return;
    }

    if (editingPinv) {
      const res = updatePurchaseInvoice(editingPinv.id, pinvForm, userProfile);
      if (res?.success) {
        setPinvActionBanner(`Đã cập nhật thành công hóa đơn ${pinvForm.serial}/${pinvForm.invoice_no}.`);
        setShowPinvModal(false);
      } else {
        notifyUiError(res?.message || 'Có lỗi khi cập nhật hóa đơn.');
      }
    } else {
      const res = addPurchaseInvoice(pinvForm, userProfile);
      if (res?.success) {
        setPinvActionBanner(`Đã thêm mới thành công hóa đơn ${pinvForm.serial}/${pinvForm.invoice_no}.`);
        setShowPinvModal(false);
      } else {
        notifyUiError(res?.message || 'Có lỗi khi thêm hóa đơn.');
      }
    }
  };

  // Handler Xóa Hóa đơn
  const handleDeletePinv = (id) => {
    setConfirmDialog({
      title: 'Xác nhận xóa hóa đơn mua vào',
      message: 'Xác nhận xóa hóa đơn mua vào này khỏi danh sách bản nháp? Thao tác sẽ được ghi nhận vào Audit Log.',
      tone: 'danger',
      confirmLabel: 'Xóa hóa đơn',
      onConfirm: () => {
        setConfirmDialog(null);
        const res = deletePurchaseInvoice(id, 'Xóa bởi kế toán viên', userProfile);
        if (res?.success) {
          setPinvActionBanner('Đã xóa thành công hóa đơn mua vào.');
        } else {
          notifyUiError(res?.message || 'Không thể xóa hóa đơn.');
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
          margin: 12mm 15mm;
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
          { id: 'XML_INVOICES', label: 'Nhập XML', icon: 'ph-file-code' },
          { id: 'RECONCILE', label: 'Đối soát NH', icon: 'ph-check-square' },
          { id: 'TAX_VAT', label: 'Thuế GTGT', icon: 'ph-bank' },
          { id: 'TAX_PIT_CIT', label: 'Thuế TNCN/TNDN', icon: 'ph-percent' },
          { id: 'PUMP_INVOICE_AUDIT', label: 'Đối soát vòi bơm', icon: 'ph-arrows-left-right' },
          ...((!userProfile || userProfile.role_code === 'DIRECTOR' || userProfile.role_code === 'ACCOUNTANT')
            ? [
                { id: 'MINVOICE_SYNC', label: 'HĐ Bán ra', icon: 'ph-arrows-clockwise' },
                { id: 'PURCHASE_INVOICES', label: 'HĐ Đầu vào', icon: 'ph-receipt' }
              ]
            : []),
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
                              {(row.tax_non_deductible || row.debit_account === '8118' || row.debit_account === '6428' || row.is_tax_valid === false) && (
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
              <label className="block font-semibold text-gray-600 mb-1">Tổng tiền (KKKNT)</label>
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

      {/* =====================================================================
          TAB 5: ĐỐI TRỪ CÔNG NỢ THEO HÓA ĐƠN & BANK STATEMENT RECONCILE SUITE
         ===================================================================== */}
      {activeSubTab === 'RECONCILE' && (
        <div className="space-y-6">
          {/* HỘP CÔNG CỤ: BANK STATEMENT RECONCILE SUITE */}
          <div className="bg-white border border-gray-100 rounded-[var(--radius-lg)] p-5 space-y-4 text-xs">
            {/* Top Toolbar: Chọn Tài khoản & Nút thao tác */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-gray-100">
              <div>
                <span className="text-[11px] text-teal-600 font-bold  tracking-wider block">
                  Chuẩn Hóa TT 99/2025/TT-BTC &bull; Đối Soát Tự Động
                </span>
                <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                  <i className="ph ph-arrows-left-right text-teal-600"></i>
                  Hộp Công Cụ Đối Chiếu & Hạch Toán Sao Kê Ngân Hàng (Bank Statement Reconcile Suite)
                </h3>
              </div>

              {/* Bộ chọn TK Ngân hàng */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-gray-500 font-medium">Tài khoản đối soát:</span>
                <div className="inline-flex rounded-[var(--radius-md)] p-0.5 bg-slate-100 border border-slate-200">
                  {[
                    { id: '1121.VCB', label: 'VCB (Tô Ký)' },
                    { id: '1121.MB', label: 'MB (Thiên An)' },
                    { id: '1121.ACB', label: 'ACB (Bình Chánh)' },
                    { id: '1121.BIDV', label: 'BIDV (Củ Chi)' },
                  ].map((bank) => (
                    <button
                      key={bank.id}
                      type="button"
                      onClick={() => setReconcileBankAccount(bank.id)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${
                        reconcileBankAccount === bank.id
                          ? 'bg-teal-700 text-white'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {bank.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Action Bar: Import File Thực Tế, Tải Mẫu XLSX/CSV, Nạp Bộ Mẫu Test, Nhập Text */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {/* 1. Nút Import File Thực Tế (.XLSX / .CSV) */}
                <label className="px-3.5 py-1.5 bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-[var(--radius-md)] flex items-center gap-1.5 transition-colors cursor-pointer text-xs">
                  <i className="ph ph-upload-simple"></i>
                  <span>Import Sao Kê Ngân Hàng (.XLSX / .CSV)</span>
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    onChange={handleImportBankStatementFile}
                    className="hidden"
                  />
                </label>

                {/* 2. Tải Template Mẫu (.XLSX) */}
                <button
                  type="button"
                  onClick={() => downloadBankStatementTemplate(reconcileBankAccount, systemConfig?.companyLegal)}
                  className="px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 font-bold rounded-[var(--radius-md)] flex items-center gap-1.5 border border-slate-200 transition-colors text-xs"
                  title="Tải mẫu Excel chuẩn sao kê có đầy đủ cột ngày, mã GD, tiền vào/ra, đối tác"
                >
                  <i className="ph ph-download-simple text-emerald-600"></i>
                  Tải mẫu (.xlsx)
                </button>

                {/* 3. Tải Template Mẫu (.CSV) */}
                <button
                  type="button"
                  onClick={() => downloadStatementTemplateCSV(reconcileBankAccount)}
                  className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-600 font-medium rounded-[var(--radius-md)] flex items-center gap-1 border border-slate-200 transition-colors text-xs"
                  title="Tải mẫu CSV chuẩn"
                >
                  <i className="ph ph-download-simple"></i>
                  Template CSV
                </button>

                {/* 4. Nạp Bộ Sao Kê Mẫu Test */}
                <button
                  type="button"
                  onClick={handleLoadSampleStatement}
                  className="px-3 py-1.5 bg-teal-50 hover:bg-teal-100 text-teal-800 font-bold rounded-[var(--radius-md)] flex items-center gap-1.5 border border-teal-200 transition-colors text-xs"
                  title="Nạp bộ 14 giao dịch sao kê thực chiến Tháng 11/2026 chuẩn TT99 để kiểm thử"
                >
                  <i className="ph ph-lightning text-teal-600"></i>
                  Nạp Bộ Sao Kê Mẫu Test (14 Giao Dịch)
                </button>

                {/* 5. Nhập / Dán sao kê text */}
                <button
                  type="button"
                  onClick={() => setShowManualBankForm((prev) => !prev)}
                  className="px-3 py-1.5 bg-slate-50 hover:bg-slate-100 text-slate-600 font-medium rounded-[var(--radius-md)] border border-slate-200 transition-colors text-xs"
                >
                  <i className="ph ph-file-text"></i>
                  {showManualBankForm ? 'Ẩn form nhập tay' : 'Nhập / Dán sao kê text'}
                </button>
              </div>

              {reconcileBankRows.length > 0 && (
                <button
                  type="button"
                  onClick={handleExecuteBatchReconcile}
                  disabled={selectedMatchRowIds.length === 0}
                  className={`px-4 py-2 rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-all ${
                    selectedMatchRowIds.length > 0
                      ? 'bg-teal-600 hover:bg-teal-700 text-white'
                      : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                  }`}
                >
                  <i className="ph ph-check-circle"></i>
                  Duyệt Đối Khớp & Ghi Sổ Hàng Loạt ({selectedMatchRowIds.length} mục)
                </button>
              )}
            </div>

            {/* Banner Thông báo */}
            {reconcileBatchBanner && (
              <div className="p-3 rounded-[var(--radius-md)] bg-teal-50 border border-teal-200 text-teal-900 font-bold flex items-center justify-between gap-2 animate-fadeIn">
                <div className="flex items-center gap-2">
                  <i className="ph ph-check text-base text-teal-600"></i>
                  <span>{reconcileBatchBanner}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setReconcileBatchBanner('')}
                  className="text-teal-700 hover:text-teal-900"
                >
                  <i className="ph ph-x"></i>
                </button>
              </div>
            )}

            {/* Form nhập tay nếu toggle */}
            {showManualBankForm && (
              <form onSubmit={handleBatchBankImport} className="p-3.5 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-700">Dán dòng sao kê thô:</span>
                  <span className="text-[11px] text-slate-500">Định dạng: Ngày | Diễn giải | Tiền vào | Tiền ra | TK Đối ứng</span>
                </div>
                <textarea
                  rows={3}
                  value={bankStatementRaw}
                  onChange={(e) => setBankStatementRaw(e.target.value)}
                  className="w-full p-2.5 border border-slate-300 rounded-lg font-mono text-xs bg-white"
                />
                <button type="submit" className="px-3.5 py-1.5 bg-[var(--teal)] hover:bg-[var(--teal)] text-white font-bold rounded-lg text-xs">
                  + Hạch toán vào sổ cái
                </button>
              </form>
            )}

            {/* BẢNG ĐỐI SOÁT 2 CỘT SIDE-BY-SIDE */}
            {reconcileBankRows.length > 0 ? (
              <div className="border border-slate-200 rounded-[var(--radius-md)] overflow-hidden">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-100/80 text-slate-700 font-bold border-b border-slate-200 text-xs">
                      <th className="p-3 text-center w-12">
                        <input
                          type="checkbox"
                          checked={
                            selectedMatchRowIds.length > 0 &&
                            selectedMatchRowIds.length ===
                              reconcileBankRows.filter(
                                (r) => !(r.matchType === 'PAYROLL_334' && isPayrollMonthAlreadyPaid)
                              ).length
                          }
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedMatchRowIds(
                                reconcileBankRows
                                  .filter((r) => !(r.matchType === 'PAYROLL_334' && isPayrollMonthAlreadyPaid))
                                  .map((r) => r.id)
                              );
                            } else {
                              setSelectedMatchRowIds([]);
                            }
                          }}
                          className="w-4 h-4 rounded text-teal-600"
                        />
                      </th>
                      <th className="p-3 w-1/2 border-r border-slate-200">
                        <div className="flex items-center gap-1.5 text-slate-800  font-bold text-[11px]">
                          <i className="ph ph-bank text-teal-700"></i>
                          <span>Cột Trái: Dòng Sao Kê Ngân Hàng</span>
                        </div>
                      </th>
                      <th className="p-3 w-1/2">
                        <div className="flex items-center gap-1.5 text-slate-800  font-bold text-[11px]">
                          <i className="ph ph-git-merge text-[var(--teal)]"></i>
                          <span>Cột Phải: Gợi Ý Đối Khớp ERP & Bút Toán TT99</span>
                        </div>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {reconcileBankRows.map((row) => {
                      const isDoublePay = row.matchType === 'PAYROLL_334' && isPayrollMonthAlreadyPaid;
                      const isChecked = selectedMatchRowIds.includes(row.id);
                      const isInflow = Number(row.inflow || 0) > 0;
                      const amount = isInflow ? Number(row.inflow) : Number(row.outflow);

                      return (
                        <tr
                          key={row.id}
                          className={`hover:bg-slate-50/70 transition-colors ${
                            isDoublePay ? 'bg-rose-50/40' : ''
                          }`}
                        >
                          {/* Checkbox chọn */}
                          <td className="p-3 text-center align-top pt-4">
                            <input
                              type="checkbox"
                              disabled={Boolean(isDoublePay)}
                              checked={isChecked}
                              onChange={() => {
                                if (isDoublePay) return;
                                setSelectedMatchRowIds((prev) =>
                                  prev.includes(row.id)
                                    ? prev.filter((id) => id !== row.id)
                                    : [...prev, row.id]
                                );
                              }}
                              className={`w-4 h-4 rounded ${
                                isDoublePay ? 'cursor-not-allowed opacity-40' : 'text-teal-600'
                              }`}
                            />
                          </td>

                          {/* CỘT TRÁI: DÒNG SAO KÊ NGÂN HÀNG */}
                          <td className="p-3 border-r border-slate-200 align-top space-y-1.5">
                            <div className="flex items-center justify-between">
                              <span className="font-mono text-slate-500 font-semibold">{row.date}</span>
                              <span
                                className={`px-2 py-0.5 rounded font-mono font-bold text-xs ${
                                  isInflow
                                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                                    : 'bg-rose-100 text-rose-800 border border-rose-200'
                                }`}
                              >
                                {isInflow ? `+${formatVND(amount)} ₫` : `-${formatVND(amount)} ₫`}
                              </span>
                            </div>
                            <div className="font-semibold text-slate-900 text-xs">{row.description}</div>
                            <div className="flex items-center gap-2 text-[11px] text-slate-500">
                              <span className="font-mono text-teal-700 font-bold">Mã GD: {row.refNo}</span>
                              <span>&bull;</span>
                              <span>Đối tác: <b>{row.counterparty}</b></span>
                            </div>
                          </td>

                          {/* CỘT PHẢI: GỢI Ý ĐỐI KHỚP ERP */}
                          <td className="p-3 align-top space-y-1.5">
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-1.5">
                                <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30">
                                  {row.matchLabel}
                                </span>
                                <span className="px-1.5 py-0.5 rounded text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  Khớp {row.matchScore}%
                                </span>
                              </div>
                              <span className="font-mono font-bold text-teal-800 text-[11px]">
                                {isInflow ? 'Báo Có (BC)' : 'Báo Nợ (BN)'}
                              </span>
                            </div>

                            <div className="font-bold text-slate-800 text-xs">
                              {row.erpRecord?.name}
                              {row.erpRecord?.code && (
                                <span className="font-mono text-slate-500 ml-1.5">({row.erpRecord?.code})</span>
                              )}
                            </div>

                            <div className="flex items-center justify-between text-[11px]">
                              <span className="font-mono font-bold text-slate-700">
                                Bút toán: Nợ {row.suggestedDebit} / Có {row.suggestedCredit}
                              </span>
                              {isDoublePay && (
                                <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-300 flex items-center gap-1">
                                  <i className="ph ph-warning"></i>
                                  ĐÃ THANH TOÁN LƯƠNG TRƯỚC ĐÓ (Chống chi 2 lần)
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-8 text-center border border-dashed border-slate-200 rounded-[var(--radius-md)] text-slate-500 space-y-2">
                <i className="ph ph-tray text-3xl text-slate-400"></i>
                <p className="font-bold text-xs text-slate-700">
                  Chưa có dòng sao kê nào được tải lên để đối khớp.
                </p>
                <p className="text-[11px] text-slate-500 max-w-lg mx-auto">
                  Bấm <b>"Import Sao Kê Ngân Hàng (.XLSX / .CSV)"</b> để tải file sao kê thực tế từ ngân hàng của bạn, hoặc bấm <b>"Nạp Bộ Sao Kê Mẫu Test"</b> để kiểm thử quy trình đối soát tự động chuẩn TT 99/2025/TT-BTC!
                </p>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
              <div className="p-4 border-b border-gray-100 flex items-center justify-between">
                <h3 className="text-sm font-bold text-gray-900">Đối Trừ Công Nợ Theo Hóa Đơn (TK 131)</h3>
                <select
                  value={selectedCustomerId}
                  onChange={(e) => setSelectedCustomerId(e.target.value)}
                  className="px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs font-bold"
                >
                  <option value="ALL">Tất cả khách hàng B2B</option>
                  {creditCustomers.map((c) => (
                    <option key={c.id} value={c.id}>{c.customer_code}</option>
                  ))}
                </select>
              </div>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                    <th className="p-3 text-center">Đối Trừ</th>
                    <th className="p-3">Phiếu / HĐ</th>
                    <th className="p-3 text-right">Số Tiền</th>
                    <th className="p-3 text-center">Trạng Thái</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {creditTransactions
                    .filter((t) => t.tx_type === 'FUEL_PICKUP' && (selectedCustomerId === 'ALL' || Number(t.customer_id) === Number(selectedCustomerId)))
                    .map((tx) => {
                      const isMatched = matchedDebtVouchers.includes(tx.id);
                      return (
                        <tr key={tx.id}>
                          <td className="p-3 text-center">
                            <input type="checkbox" checked={isMatched} onChange={() => toggleMatchDebtVoucher(tx.id)} className="w-4 h-4 rounded" />
                          </td>
                          <td className="p-3 font-mono font-bold">{tx.voucher_code} ({tx.company_name.slice(0, 20)}...)</td>
                          <td className="p-3 text-right font-bold">{formatVND(tx.amount)} ₫</td>
                          <td className="p-3 text-center font-bold text-green-700">{isMatched ? 'Đã đối trừ' : 'Chờ thu'}</td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>

            <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
              <div className="p-4 border-b border-gray-100">
                <h3 className="text-sm font-bold text-gray-900">Đối Chiếu Sao Kê TK 1121</h3>
              </div>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                    <th className="p-3 text-center">Khớp SK</th>
                    <th className="p-3">Chứng Từ</th>
                    <th className="p-3">Diễn Giải</th>
                    <th className="p-3 text-right">Số Tiền</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {bankJournalRows.map((je) => {
                    const isRec = bankReconciledIds.includes(je.id);
                    const isInflow = je.debit_account === '1121';
                    return (
                      <tr key={je.id}>
                        <td className="p-3 text-center">
                          <input type="checkbox" checked={isRec} onChange={() => toggleBankReconcile(je.id)} className="w-4 h-4 rounded" />
                        </td>
                        <td className="p-3 font-mono font-bold">{je.voucher_no}</td>
                        <td className="p-3">{je.description}</td>
                        <td className={`p-3 text-right font-bold ${isInflow ? 'text-green-700' : 'text-red-600'}`}>
                          {isInflow ? `+${formatVND(je.amount)}` : `-${formatVND(je.amount)}`} ₫
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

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
                Kỳ tính thuế: <b>{vatPeriodType === 'QUARTER' ? vatQuarter : taxPeriod}</b> • Áp dụng Thông tư 80/2021/TT-BTC & TT 99/2025/TT-BTC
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
                  <option value="Q1-2026">Quý 1 / 2026 (T1 - T3)</option>
                  <option value="Q2-2026">Quý 2 / 2026 (T4 - T6)</option>
                  <option value="Q3-2026">Quý 3 / 2026 (T7 - T9)</option>
                  <option value="Q4-2026">Quý 4 / 2026 (T10 - T12)</option>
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
                  <td className="p-2.5 pl-6 border-r border-gray-200">Hàng hóa, dịch vụ bán ra không phải tính nộp thuế (KKKNT)</td>
                  <td className="p-2.5 text-center font-mono font-bold text-slate-600 border-r border-gray-200">[32a]</td>
                  <td className="p-2.5 text-right font-mono text-slate-700 tabular-nums border-r border-gray-200">
                    {formatVND(vatReturnSummary.box32a)} ₫
                  </td>
                  <td className="p-2.5 text-right font-mono text-slate-400 border-r border-gray-200">-</td>
                  <td className="p-2.5 text-slate-500 text-[11px]">Bán hàng đại lý / Không kê khai nộp thuế</td>
                </tr>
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
                    [34] = [26]+[27]+[28]+[30]+[32]+[32a] • [35] = [29]+[31]+[33]
                  </td>
                </tr>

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
                  {salesInvoices.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="p-6 text-center text-slate-400 italic">
                        Chưa có dữ liệu hóa đơn bán ra. Vui lòng kéo từ Cổng M-Invoice tại Tab 9.
                      </td>
                    </tr>
                  ) : (
                    salesInvoices.map((inv) => (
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
          TAB 7: TỜ KHAI THUẾ TNCN (05/KK-TNCN) & TẠM TÍNH THUẾ TNDN (20%)
         ===================================================================== */}
      {activeSubTab === 'TAX_PIT_CIT' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
          {/* Tờ khai Thuế TNCN 05/KK-TNCN */}
          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-6 space-y-4">
            <h3 className="text-base font-bold text-gray-900">
              1. Tờ Khai Khấu Trừ Thuế TNCN (Mẫu 05/KK-TNCN - Kỳ {taxPeriod})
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
                      (Tự động gom từ TK 6358 lãi vay không trừ, TK 6428 CP không hóa đơn, TK 8118 phạt VPHC)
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
          TAB 9: ĐỒNG BỘ HĐĐT BÁN RA (M-INVOICE) & PHÂN LOẠI 3 TẦNG DOANH THU
         ===================================================================== */}
      {activeSubTab === 'MINVOICE_SYNC' && (
        <div className="space-y-6">
          {/* Banner thông báo */}
          {minvoiceBanner && (
            <div className="p-4 rounded-[var(--radius-lg)] bg-teal-50 border border-teal-200 text-xs font-semibold text-teal-900 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <i className="ph ph-check-circle text-teal-600 text-lg shrink-0"></i>
                <span>{minvoiceBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => setMinvoiceBanner('')}
                className="text-teal-600 hover:text-teal-800 text-sm"
              >
                &times;
              </button>
            </div>
          )}

          {/* Thanh Công Cụ Lọc & Kéo Dữ Liệu */}
          <div className="bg-white rounded-[var(--radius-lg)] p-5 border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-500  mb-1">Từ ngày</label>
                  <input
                    type="date"
                    value={minvoiceFromDate}
                    onChange={(e) => setMinvoiceFromDate(e.target.value)}
                    className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold text-slate-900 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-500  mb-1">Đến ngày</label>
                  <input
                    type="date"
                    value={minvoiceToDate}
                    onChange={(e) => setMinvoiceToDate(e.target.value)}
                    className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold text-slate-900 focus:bg-white"
                  />
                </div>

                {/* Chọn Ký hiệu hóa đơn */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-500  mb-1">Ký hiệu lọc</label>
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {(systemConfig?.mInvoiceConfig?.serialMappings || [
                      { serial: '1C26THS', status: 'ACTIVE_EGAS' },
                      { serial: '1C25THS', status: 'ARCHIVED' },
                      { serial: '1C26TH2', status: 'STANDBY' },
                    ]).map((s) => {
                      const isChecked = selectedSerials.includes(s.serial);
                      return (
                        <button
                          key={s.serial}
                          type="button"
                          onClick={() => {
                            setSelectedSerials((prev) =>
                              isChecked ? prev.filter((x) => x !== s.serial) : [...prev, s.serial]
                            );
                          }}
                          className={`px-2 py-1 rounded-lg text-xs font-mono font-bold transition-all border ${
                            isChecked
                              ? s.status === 'ACTIVE_EGAS'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                                : s.status === 'ARCHIVED'
                                ? 'bg-slate-100 text-slate-700 border-slate-300'
                                : 'bg-amber-50 text-amber-800 border-amber-300'
                              : 'bg-white text-slate-400 border-slate-200'
                          }`}
                        >
                          {isChecked ? '✓ ' : '+ '}
                          {s.serial}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Nút hành động kéo & Import */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2.5 py-1 rounded-lg text-xs font-bold bg-slate-100 text-slate-700 border border-slate-200">
                  {systemConfig?.mInvoiceConfig?.connectionMode === 'LIVE' ? '⚡ LIVE' : '🧪 SANDBOX'}
                </span>

                <button
                  type="button"
                  onClick={handlePullMInvoice}
                  disabled={isPullingMinvoice}
                  className="px-4 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-2 transition-all disabled:opacity-50"
                >
                  <i className={`ph ${isPullingMinvoice ? 'ph-spinner animate-spin' : 'ph-cloud-arrow-down'} text-base`}></i>
                  <span>{isPullingMinvoice ? 'Đang kéo...' : 'Kéo từ API M-Invoice'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => downloadMInvoiceTemplate(systemConfig?.companyLegal)}
                  className="px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-all"
                  title="Tải file mẫu Excel Bảng kê hóa đơn bán ra khớp chuẩn parser M-Invoice"
                >
                  <i className="ph ph-download-simple text-base text-teal-600"></i>
                  <span>Tải mẫu (.xlsx)</span>
                </button>

                <label className="px-4 py-2 bg-white hover:bg-slate-50 text-slate-800 border border-slate-200 rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-2 cursor-pointer transition-all">
                  <i className="ph ph-file-arrow-up text-base text-teal-600"></i>
                  <span>Import Excel Bảng Kê</span>
                  <input
                    type="file"
                    accept=".xlsx, .xls, .csv"
                    onChange={handleImportMInvoiceExcel}
                    className="hidden"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* 5 Thẻ Tổng Hợp KPI */}
          {(() => {
            const allInvs = activeDisplayInvoices;
            const b2bInvs = allInvs.filter((i) => i.classification === 'B2B_CREDIT');
            const compCashInvs = allInvs.filter((i) => i.classification === 'COMPANY_CASH');
            const retailInvs = allInvs.filter((i) => i.classification === 'RETAIL');
            const warnInvs = allInvs.filter(
              (i) =>
                i.invoice_status === 'CANCELLED' ||
                i.invoice_status === 'ADJUSTED' ||
                i.invoice_status === 'REPLACED' ||
                i.invoice_status === 'ADJUSTMENT_DEC'
            );

            const isInactiveInv = (i) => i.invoice_status === 'CANCELLED' || i.invoice_status === 'REPLACED';

            const totalAmount = allInvs.reduce((s, i) => s + (isInactiveInv(i) ? 0 : Number(i.total_amount || 0)), 0);
            const b2bAmount = b2bInvs.reduce((s, i) => s + (isInactiveInv(i) ? 0 : Number(i.total_amount || 0)), 0);
            const compCashAmount = compCashInvs.reduce((s, i) => s + (isInactiveInv(i) ? 0 : Number(i.total_amount || 0)), 0);
            const retailAmount = retailInvs.reduce((s, i) => s + (isInactiveInv(i) ? 0 : Number(i.total_amount || 0)), 0);

            return (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                <div className="bg-white rounded-[var(--radius-lg)] p-4 border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] space-y-1">
                  <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
                    <span>Tổng Doanh Thu HĐ</span>
                    <i className="ph ph-receipt text-[var(--teal)] text-base"></i>
                  </div>
                  <p className="text-xl font-bold text-slate-900 tabular-nums">{formatVND(totalAmount)} ₫</p>
                  <p className="text-[11px] text-slate-500 font-medium">Tổng {allInvs.length} hóa đơn trong kỳ</p>
                </div>

                <div className="bg-white rounded-[var(--radius-lg)] p-4 border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] space-y-1">
                  <div className="flex items-center justify-between text-purple-600 text-xs font-medium">
                    <span>Tầng 1: B2B Công Nợ</span>
                    <i className="ph ph-buildings text-purple-600 text-base"></i>
                  </div>
                  <p className="text-xl font-bold text-purple-700 tabular-nums">{formatVND(b2bAmount)} ₫</p>
                  <p className="text-[11px] text-purple-600 font-medium">{b2bInvs.length} HĐ • Nợ TK 131</p>
                </div>

                <div className="bg-white rounded-[var(--radius-lg)] p-4 border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] space-y-1">
                  <div className="flex items-center justify-between text-teal-600 text-xs font-medium">
                    <span>Tầng 2: Cty Trả Ngay</span>
                    <i className="ph ph-credit-card text-teal-600 text-base"></i>
                  </div>
                  <p className="text-xl font-bold text-teal-700 tabular-nums">{formatVND(compCashAmount)} ₫</p>
                  <p className="text-[11px] text-teal-600 font-medium">{compCashInvs.length} HĐ • Vãng lai (131-KL)</p>
                </div>

                <div className="bg-white rounded-[var(--radius-lg)] p-4 border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] space-y-1">
                  <div className="flex items-center justify-between text-slate-600 text-xs font-medium">
                    <span>Tầng 3: Khách Bán Lẻ</span>
                    <i className="ph ph-gas-pump text-slate-600 text-base"></i>
                  </div>
                  <p className="text-xl font-bold text-slate-800 tabular-nums">{formatVND(retailAmount)} ₫</p>
                  <p className="text-[11px] text-slate-500 font-medium">{retailInvs.length} HĐ • Bảng kê NĐ 70</p>
                </div>

                <div className="bg-white rounded-[var(--radius-lg)] p-4 border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] space-y-1">
                  <div className="flex items-center justify-between text-rose-600 text-xs font-medium">
                    <span>Cảnh Báo & Hủy</span>
                    <i className="ph ph-warning-octagon text-rose-600 text-base"></i>
                  </div>
                  <p className="text-xl font-bold text-rose-600 tabular-nums">{warnInvs.length} HĐ</p>
                  <p className="text-[11px] text-rose-500 font-medium">Loại trừ khỏi doanh thu</p>
                </div>
              </div>
            );
          })()}

          {/* Bảng Dữ Liệu Xem Trước & Phân Loại 3 Tầng */}
          <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] overflow-hidden space-y-0">
            {/* Thanh Tab phân loại nhanh */}
            <div className="p-3 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {[
                  { key: 'ALL', label: 'Tất cả' },
                  { key: 'B2B_CREDIT', label: 'Tầng 1: B2B Công nợ' },
                  { key: 'COMPANY_CASH', label: 'Tầng 2: Cty Trả ngay' },
                  { key: 'RETAIL', label: 'Tầng 3: Khách lẻ' },
                  { key: 'WARNING', label: '⚠️ Cảnh báo / Đã hủy' },
                ].map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setMinvoiceFilter(f.key)}
                    className={`px-3 py-1.5 rounded-lg font-bold transition-all ${
                      minvoiceFilter === f.key
                        ? 'bg-white text-slate-900 font-bold border border-slate-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              {/* Nút Hạch toán chính */}
              <button
                type="button"
                onClick={handleSaveAndPostLedger}
                className="px-4 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-all"
              >
                <i className="ph ph-lightning text-white"></i>
                <span>Lưu & Hạch toán Doanh thu TT99</span>
              </button>
            </div>

            {/* Bảng danh sách */}
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50/50 text-slate-500  text-[11px] font-semibold border-b border-slate-100">
                    <th className="p-3.5">Ký Hiệu / Số HĐ</th>
                    <th className="p-3.5">Ngày & Trạm</th>
                    <th className="p-3.5">Khách Hàng & MST</th>
                    <th className="p-3.5">Hàng Hóa & Loại</th>
                    <th className="p-3.5 text-right">Doanh Thu Chưa Thuế</th>
                    <th className="p-3.5 text-right">Thuế GTGT</th>
                    <th className="p-3.5 text-right font-bold">Tổng Thanh Toán</th>
                    <th className="p-3.5 text-center">Phân Tầng Doanh Thu</th>
                    <th className="p-3.5 text-center">Trạng Thái HĐ</th>
                    <th className="p-3.5 text-center">Ghi Sổ TT99</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(() => {
                    const filtered = activeDisplayInvoices.filter((inv) => {
                      if (minvoiceFilter === 'B2B_CREDIT') return inv.classification === 'B2B_CREDIT';
                      if (minvoiceFilter === 'COMPANY_CASH') return inv.classification === 'COMPANY_CASH';
                      if (minvoiceFilter === 'RETAIL') return inv.classification === 'RETAIL';
                      if (minvoiceFilter === 'WARNING')
                        return (
                          inv.invoice_status === 'CANCELLED' ||
                          inv.invoice_status === 'ADJUSTED' ||
                          inv.invoice_status === 'REPLACED' ||
                          inv.invoice_status === 'ADJUSTMENT_DEC'
                        );
                      return true;
                    });

                    if (filtered.length === 0) {
                      return (
                        <tr>
                          <td colSpan={10} className="p-8 text-center text-slate-400 italic">
                            Không có hóa đơn nào phù hợp với bộ lọc hiện tại. Bấm "Kéo từ API M-Invoice" để tải dữ liệu.
                          </td>
                        </tr>
                      );
                    }

                    return filtered.map((inv) => {
                      const serialMapping = (systemConfig?.mInvoiceConfig?.serialMappings || []).find(
                        (s) => s.serial === inv.serial
                      );
                      const isStandby = serialMapping?.status === 'STANDBY';
                      const isArchived = serialMapping?.status === 'ARCHIVED';
                      const isCancelled = inv.invoice_status === 'CANCELLED';
                      const isReplaced = inv.invoice_status === 'REPLACED';
                      const isReplacement = inv.invoice_status === 'REPLACEMENT';
                      const isAdjInc = inv.invoice_status === 'ADJUSTMENT_INC';
                      const isAdjDec = inv.invoice_status === 'ADJUSTMENT_DEC';
                      const isInactive = isCancelled || isReplaced;
                      const fuelLine = (inv.lines || [])[0] || {};

                      return (
                        <tr
                          key={inv.id}
                          className={`hover:bg-slate-50/70 transition-colors ${
                            isInactive ? 'bg-rose-50/20 text-slate-400 line-through opacity-70' : ''
                          }`}
                        >
                          <td className="p-3.5 whitespace-nowrap">
                            <span className={`font-mono font-bold block ${isInactive ? 'text-slate-400 line-through' : 'text-slate-900'}`}>
                              {inv.serial}/{inv.invoice_no}
                            </span>
                            {inv.ref_invoice_no && (
                              <span className="text-[11px] text-purple-700 font-mono font-bold block">
                                {isReplacement ? `Thay thế HĐ: ${inv.ref_invoice_no}` : `Đ/c cho HĐ: ${inv.ref_invoice_no}`}
                              </span>
                            )}
                            {inv.unique_key && (
                              <span className="text-[11px] text-slate-400 font-mono block">
                                key: {inv.unique_key}
                              </span>
                            )}
                          </td>

                          <td className="p-3.5 whitespace-nowrap">
                            <span className="font-mono font-medium text-slate-700 block">{inv.invoice_date}</span>
                            <span className="text-[11px] text-slate-500 font-semibold block">
                              {inv.station_code || 'HSP-CH01'}
                            </span>
                          </td>

                          <td className="p-3.5 max-w-xs">
                            <span className="font-medium text-slate-900 block truncate" title={inv.buyer_name}>
                              {inv.buyer_name}
                            </span>
                            {inv.buyer_tax_code ? (
                              <span className="font-mono text-[11px] font-bold text-[var(--teal)]">
                                MST: {inv.buyer_tax_code}
                              </span>
                            ) : (
                              <span className="text-[11px] text-slate-400 italic">Khách lẻ / Không MST</span>
                            )}
                          </td>

                          <td className="p-3.5 whitespace-nowrap">
                            <span className="font-medium text-slate-800 block">
                              {fuelLine.item_name || 'Xăng dầu'}
                            </span>
                            <span
                              className={`inline-block px-1.5 py-0.2 rounded text-[11px] font-bold ${
                                fuelLine.is_fuel
                                  ? 'bg-[var(--teal-soft)] text-[var(--teal)]'
                                  : 'bg-amber-50 text-amber-700'
                              }`}
                            >
                              {fuelLine.is_fuel ? '⛽ Xăng dầu' : '🛢️ Dầu nhớt / Khác'}
                            </span>
                          </td>

                          <td className="p-3.5 text-right tabular-nums text-slate-800 font-medium whitespace-nowrap">
                            {formatVND(inv.total_pre_tax)} ₫
                          </td>

                          <td className="p-3.5 text-right tabular-nums text-[var(--teal)] font-medium whitespace-nowrap">
                            {formatVND(inv.total_vat)} ₫
                          </td>

                          <td className="p-3.5 text-right tabular-nums font-bold text-slate-900 whitespace-nowrap">
                            {isAdjDec ? (
                              <span className="text-amber-700 font-bold">-{formatVND(Math.abs(inv.total_amount))} ₫</span>
                            ) : (
                              <span>{formatVND(inv.total_amount)} ₫</span>
                            )}
                          </td>

                          {/* Phân tầng Doanh thu & Thao tác Treo nợ */}
                          <td className="p-3.5 text-center whitespace-nowrap">
                            {inv.classification === 'B2B_CREDIT' ? (
                              <span className="px-2.5 py-1 rounded-[var(--radius-sm)] text-[11px] font-bold bg-purple-50 text-purple-700 border border-purple-200 inline-flex items-center gap-1">
                                <i className="ph ph-buildings text-xs"></i>
                                <span>B2B Công nợ (TK 131)</span>
                              </span>
                            ) : inv.classification === 'COMPANY_CASH' ? (
                              <div className="inline-flex flex-col items-center gap-1">
                                <span className="px-2.5 py-1 rounded-[var(--radius-sm)] text-[11px] font-bold bg-teal-50 text-teal-700 border border-teal-200 inline-flex items-center gap-1">
                                  <span>Cty Trả ngay (131-KL)</span>
                                </span>
                                {!inv.posted_to_ledger && (
                                  <button
                                    type="button"
                                    onClick={() => setTreoModalInvoice(inv)}
                                    className="px-2 py-0.5 rounded text-[11px] font-bold bg-purple-100 hover:bg-purple-200 text-purple-800 transition-colors flex items-center gap-0.5"
                                    title="Chuyển sang theo dõi công nợ B2B cho khách hàng này"
                                  >
                                    <i className="ph ph-arrow-fat-line-right text-xs"></i>
                                    <span>Treo nợ B2B</span>
                                  </button>
                                )}
                              </div>
                            ) : (
                              <span className="px-2.5 py-1 rounded-[var(--radius-sm)] text-[11px] font-bold bg-slate-100 text-slate-600 border border-slate-200">
                                Khách lẻ (131-KL)
                              </span>
                            )}
                          </td>

                          {/* Trạng thái HĐ & Cảnh báo rủi ro */}
                          <td className="p-3.5 text-center whitespace-nowrap">
                            {isCancelled ? (
                              <span className="px-2 py-1 rounded-md text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-300 block">
                                ❌ ĐÃ HỦY (Loại khỏi DT)
                              </span>
                            ) : isReplaced ? (
                              <span className="px-2 py-1 rounded-md text-[11px] font-bold bg-slate-100 text-slate-500 border border-slate-300 block line-through">
                                ⚠️ ĐÃ THAY THẾ
                              </span>
                            ) : isReplacement ? (
                              <span className="px-2 py-1 rounded-md text-[11px] font-bold bg-purple-50 text-purple-700 border border-purple-200 block">
                                🔄 HĐ THAY THẾ
                              </span>
                            ) : isAdjInc ? (
                              <span className="px-2 py-1 rounded-md text-[11px] font-bold bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30 block">
                                📈 Đ/C TĂNG
                              </span>
                            ) : isAdjDec ? (
                              <span className="px-2 py-1 rounded-md text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200 block">
                                📉 Đ/C GIẢM
                              </span>
                            ) : (
                              <span className="px-2 py-1 rounded-md text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 block">
                                ✓ HĐ GỐC (ĐÃ KÝ)
                              </span>
                            )}
                            {isStandby && (
                              <span className="text-[11px] text-rose-600 font-bold block mt-1">
                                ⚠️ Mã dự phòng!
                              </span>
                            )}
                            {isArchived && (
                              <span className="text-[11px] text-amber-600 font-bold block mt-1">
                                ⚠️ Ký hiệu cũ 2025!
                              </span>
                            )}
                          </td>

                          {/* Trạng thái Ghi sổ TT99 */}
                          <td className="p-3.5 text-center whitespace-nowrap">
                            {inv.posted_to_ledger ? (
                              <span className="px-2.5 py-1 rounded-[var(--radius-sm)] text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-300 flex items-center justify-center gap-1">
                                <i className="ph ph-check text-xs"></i>
                                <span>Đã ghi sổ ({inv.journal_entry_id || 'TT99'})</span>
                              </span>
                            ) : (
                              <span className="px-2.5 py-1 rounded-[var(--radius-sm)] text-[11px] font-semibold text-slate-500 bg-slate-100 border border-slate-200">
                                Chưa ghi sổ
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    });
                  })()}
                </tbody>
              </table>
            </div>
          </div>

          {/* Modal Treo Nợ B2B */}
          {treoModalInvoice && (
            <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
              <div className="bg-white rounded-[var(--radius-lg)] max-w-lg w-full p-5 border border-slate-100 space-y-4 animate-in fade-in zoom-in-95">
                <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <i className="ph ph-buildings text-purple-600 text-base"></i>
                    <span>Treo Nợ B2B Cho Hóa Đơn Số {treoModalInvoice.invoice_no}</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => setTreoModalInvoice(null)}
                    className="text-slate-400 hover:text-slate-600 text-lg"
                  >
                    &times;
                  </button>
                </div>

                <div className="space-y-3 text-xs">
                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] space-y-1">
                    <p className="text-slate-600">
                      Khách hàng trên HĐ: <b>{treoModalInvoice.buyer_name}</b>
                    </p>
                    <p className="text-slate-600">
                      MST: <b>{treoModalInvoice.buyer_tax_code || '(Chưa có MST)'}</b> • Tổng tiền: <b>{formatVND(treoModalInvoice.total_amount)} ₫</b>
                    </p>
                  </div>

                  <div>
                    <label className="block text-slate-700 font-bold mb-1">
                      1. Chọn khách hàng B2B có sẵn trong danh mục công nợ:
                    </label>
                    <div className="space-y-1.5 max-h-48 overflow-y-auto border border-slate-200 rounded-[var(--radius-md)] p-2">
                      {creditCustomers
                        .filter((c) => !c.is_retail_pool)
                        .map((c) => (
                          <div
                            key={c.id}
                            onClick={() => handleToggleTreoNoB2B(treoModalInvoice.id, c.id)}
                            className="p-2.5 rounded-lg hover:bg-purple-50 cursor-pointer flex items-center justify-between text-xs border border-transparent hover:border-purple-200 transition-colors"
                          >
                            <div>
                              <p className="font-bold text-slate-900">{c.company_name}</p>
                              <p className="text-slate-500 font-mono text-[11px]">
                                Mã: {c.customer_code} • MST: {c.tax_code || '-'}
                              </p>
                            </div>
                            <span className="text-[11px] font-bold text-purple-700 bg-purple-50 px-2 py-0.5 rounded">
                              Gán nợ &rarr;
                            </span>
                          </div>
                        ))}
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-3">
                    <span className="text-slate-500">Hoặc khách hàng chưa có trong hệ thống?</span>
                    <button
                      type="button"
                      onClick={() => {
                        setQuickCustForm({
                          company_name: treoModalInvoice.buyer_name || '',
                          tax_code: treoModalInvoice.buyer_tax_code || '',
                          address: treoModalInvoice.buyer_address || 'TP. Hồ Chí Minh',
                          credit_limit: 50000000,
                          credit_limit_liters: 2000,
                          payment_term_days: 15,
                          station_id: treoModalInvoice.station_id || 1,
                        });
                        setShowQuickCustModal(true);
                      }}
                      className="px-3 py-1.5 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-lg font-bold flex items-center gap-1.5 text-xs"
                    >
                      <i className="ph ph-plus"></i>
                      <span>+ Tạo nhanh khách B2B theo MST</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Modal Tạo Nhanh Khách B2B Theo MST */}
          {showQuickCustModal && (
            <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
              <div className="bg-white rounded-[var(--radius-lg)] max-w-lg w-full p-5 border border-slate-100 space-y-4 animate-in fade-in zoom-in-95">
                <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <i className="ph ph-user-plus text-[var(--teal)] text-base"></i>
                    <span>Tạo Nhanh Khách Hàng B2B Mới Theo MST</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowQuickCustModal(false)}
                    className="text-slate-400 hover:text-slate-600 text-lg"
                  >
                    &times;
                  </button>
                </div>

                <div className="space-y-3 text-xs">
                  <div>
                    <label className="block text-slate-600 font-medium mb-1">Tên Doanh Nghiệp (Khách Hàng B2B)</label>
                    <input
                      type="text"
                      value={quickCustForm.company_name}
                      onChange={(e) => setQuickCustForm({ ...quickCustForm, company_name: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg font-bold text-slate-900"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-600 font-medium mb-1">Mã Số Thuế (MST)</label>
                      <input
                        type="text"
                        value={quickCustForm.tax_code}
                        onChange={(e) => setQuickCustForm({ ...quickCustForm, tax_code: e.target.value })}
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono font-bold text-[var(--teal)]"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 font-medium mb-1">Hạn Thanh Toán (Ngày)</label>
                      <input
                        type="number"
                        value={quickCustForm.payment_term_days}
                        onChange={(e) => setQuickCustForm({ ...quickCustForm, payment_term_days: Number(e.target.value) })}
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg font-bold"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-600 font-medium mb-1">Hạn Mức Tiền Nợ (VNĐ)</label>
                      <CurrencyInput
                        value={quickCustForm.credit_limit}
                        onChange={(val) => setQuickCustForm({ ...quickCustForm, credit_limit: val })}
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 font-medium mb-1">Hạn Mức Lít (Lít)</label>
                      <CurrencyInput
                        allowDecimal
                        maxDecimals={2}
                        value={quickCustForm.credit_limit_liters}
                        onChange={(val) => setQuickCustForm({ ...quickCustForm, credit_limit_liters: val })}
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg font-bold"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-slate-600 font-medium mb-1">Địa Chỉ</label>
                    <input
                      type="text"
                      value={quickCustForm.address}
                      onChange={(e) => setQuickCustForm({ ...quickCustForm, address: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-slate-800"
                    />
                  </div>

                  <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowQuickCustModal(false)}
                      className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-[var(--radius-md)] font-semibold"
                    >
                      Hủy bỏ
                    </button>
                    <button
                      type="button"
                      onClick={handleQuickCreateB2BCustomer}
                      className="px-4 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-[var(--radius-md)] font-bold"
                    >
                      Tạo & Gán Nợ Ngay
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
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
                    <option value="Q1-2026">Quý I / 2026 (01/01 - 31/03)</option>
                    <option value="Q2-2026">Quý II / 2026 (01/04 - 30/06)</option>
                    <option value="Q3-2026">Quý III / 2026 (01/07 - 30/09)</option>
                    <option value="Q4-2026">Quý IV / 2026 (01/10 - 31/12)</option>
                  </select>
                )}

                {bookPeriodType === 'YEAR' && (
                  <select
                    value={bookYear}
                    onChange={(e) => setBookYear(e.target.value)}
                    className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-bold text-slate-800"
                  >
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
                  {stations.map((s) => (
                    <option key={s.id || s.code} value={s.code}>
                      {s.code} - {s.name}
                    </option>
                  ))}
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
                            a.type === 'TSCĐ' ? 'bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30' : 'bg-purple-50 text-purple-700 border border-purple-200'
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
          TAB 10: HÓA ĐƠN ĐẦU VÀO & CHI PHÍ MUA NGOÀI
         ===================================================================== */}
      {activeSubTab === 'PURCHASE_INVOICES' && (
        <div className="space-y-6">
          {/* Status & Notification Banner */}
          {pinvActionBanner && (
            <div className={`p-4 rounded-[var(--radius-lg)] text-xs font-bold flex items-center justify-between ${
              pinvActionBanner.startsWith('error:')
                ? 'bg-rose-50 border border-rose-200 text-rose-800'
                : 'bg-emerald-50 border border-emerald-200 text-emerald-800'
            }`}>
              <div className="flex items-center gap-2">
                <i className={`ph ${pinvActionBanner.startsWith('error:') ? 'ph-warning-circle' : 'ph-check-circle'} text-base`}></i>
                <span>{pinvActionBanner.replace('error:', '')}</span>
              </div>
              <button type="button" onClick={() => setPinvActionBanner('')}><i className="ph ph-x"></i></button>
            </div>
          )}

          {/* Cảnh báo Rủi ro Thuế tự động nếu có hóa đơn tiền mặt >= 5.000.000đ */}
          {pinvCashOverThresholdList.length > 0 && (
            <div className="p-4 rounded-[var(--radius-lg)] bg-rose-50 border border-rose-300 text-rose-900 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-bold text-sm text-rose-800">
                  <i className="ph ph-shield-warning text-lg text-rose-600"></i>
                  <span>CẢNH BÁO RỦI RO THUẾ: PHÁT HIỆN {pinvCashOverThresholdList.length} HÓA ĐƠN TIỀN MẶT &ge; {formatVND(nonCashThreshold)} ₫</span>
                </div>
                <span className="px-2.5 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-rose-200 text-rose-900">
                  Nghị định 181/2025/NĐ-CP
                </span>
              </div>
              <p className="text-xs text-rose-800 leading-relaxed">
                Theo quy định bắt buộc từ ngày <b>01/07/2025</b>, hóa đơn từng lần mua hàng hóa/dịch vụ từ <b>{formatVND(nonCashThreshold)} ₫</b> thanh toán bằng tiền mặt <b>KHÔNG đủ điều kiện khấu trừ thuế GTGT (1331)</b> và <b>bị loại trừ khỏi chi phí hợp lý khi quyết toán thuế TNDN (Chỉ tiêu B4)</b>.
              </p>
              <div className="flex items-center gap-2 pt-1 flex-wrap">
                <span className="text-xs font-semibold text-rose-900">Khuyến nghị xử lý:</span>
                <span className="text-xs bg-white/90 px-2.5 py-1 rounded-lg border border-rose-200 font-medium">
                  Chuyển trạng thái sang "Chưa thanh toán (331)" hoặc lập Ủy nhiệm chi "Chuyển khoản (1121)"
                </span>
              </div>
            </div>
          )}

          {/* Thanh Công Cụ & Bộ Lọc Nâng Cao */}
          <div className="bg-white rounded-[var(--radius-lg)] p-5 border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-500  tracking-wider mb-1">Kỳ Tháng</label>
                  <input
                    type="month"
                    value={pinvMonth}
                    onChange={(e) => setPinvMonth(e.target.value)}
                    className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-bold font-mono"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500  tracking-wider mb-1">Cửa Hàng / Trạm</label>
                  <select
                    value={pinvStation}
                    onChange={(e) => setPinvStation(e.target.value)}
                    className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-semibold"
                  >
                    <option value="ALL">Toàn công ty (Tất cả)</option>
                    <option value="VP">Khối Văn Phòng</option>
                    {stations.map((s) => (
                      <option key={s.id} value={s.station_code}>
                        {s.station_code} - {s.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500  tracking-wider mb-1">Loại Chi Phí</label>
                  <select
                    value={pinvExpenseType}
                    onChange={(e) => setPinvExpenseType(e.target.value)}
                    className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-semibold"
                  >
                    <option value="ALL">Tất cả loại chi phí</option>
                    <option value="FUEL_INVENTORY">Nhiên liệu nhập kho (1561)</option>
                    <option value="FREIGHT_1562">Cước vận chuyển xăng dầu (1562)</option>
                    <option value="OPERATING_641">Chi phí Trạm bán lẻ (641)</option>
                    <option value="ADMIN_642">Chi phí Văn phòng QLDN (642)</option>
                    <option value="PREPAID_242">Chi phí Trả trước (242)</option>
                    <option value="FIXED_ASSET_211">Tài sản Cố định (211)</option>
                    <option value="TOOLS_153">Công cụ dụng cụ (153)</option>
                    <option value="OTHER">Chi phí khác (811)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500  tracking-wider mb-1">Trạng Thái Thanh Toán</label>
                  <select
                    value={pinvPaymentStatus}
                    onChange={(e) => setPinvPaymentStatus(e.target.value)}
                    className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-semibold"
                  >
                    <option value="ALL">Tất cả trạng thái</option>
                    <option value="UNPAID_331">Chưa thanh toán (Treo 331)</option>
                    <option value="PAID_BANK">Đã thanh toán Chuyển khoản (1121)</option>
                    <option value="PAID_CASH_VP">Đã chi Tiền mặt VP (1111)</option>
                    <option value="PAID_CASH_STATION">Đã chi Tiền mặt Trạm (1111)</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {/* Nút Import XML Đầu Vào Hàng Loạt */}
                <label className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors">
                  <i className="ph ph-file-code text-teal-400"></i>
                  <span>Import Hóa Đơn XML Mua Vào</span>
                  <input
                    type="file"
                    multiple
                    accept=".xml"
                    onChange={handleMultiXmlUpload}
                    className="hidden"
                  />
                </label>

                {/* Nút Nhập Tay Hóa Đơn */}
                <button
                  type="button"
                  onClick={() => handleOpenPinvModal()}
                  className="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-colors"
                >
                  <i className="ph ph-plus-circle"></i>
                  <span>+ Nhập Tay Hóa Đơn</span>
                </button>
              </div>
            </div>

            {/* Ô tìm kiếm nhanh */}
            <div className="pt-2">
              <div className="relative">
                <i className="ph ph-magnifying-glass absolute left-3 top-2.5 text-slate-400"></i>
                <input
                  type="text"
                  placeholder="Tìm kiếm theo Tên nhà cung cấp, Mã số thuế, Số hóa đơn, Ký hiệu hoặc diễn giải..."
                  value={pinvSearch}
                  onChange={(e) => setPinvSearch(e.target.value)}
                  className="w-full pl-9 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium focus:bg-white transition-colors"
                />
              </div>
            </div>
          </div>

          {/* 4 Thẻ Thống Kê Tổng Quan */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500">Tổng Tiền Hàng (Trước Thuế)</span>
                <div className="w-8 h-8 rounded-[var(--radius-md)] bg-slate-50 flex items-center justify-center text-slate-700 font-bold text-sm">
                  <i className="ph ph-shopping-cart"></i>
                </div>
              </div>
              <div className="text-lg font-bold text-slate-900 font-mono mt-2">
                {formatVND(pinvTotals.sumPreTax)} ₫
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                {filteredPurchaseInvoices.length} hóa đơn trong kỳ
              </div>
            </div>

            <div className="p-4 bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500">Tổng Thuế GTGT Đầu Vào</span>
                <div className="w-8 h-8 rounded-[var(--radius-md)] bg-teal-50 flex items-center justify-center text-teal-700 font-bold text-sm">
                  <i className="ph ph-receipt"></i>
                </div>
              </div>
              <div className="text-lg font-bold text-teal-700 font-mono mt-2">
                {formatVND(pinvTotals.sumVat)} ₫
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Khai báo trên Tờ khai 01/GTGT
              </div>
            </div>

            <div className="p-4 bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500">Thuế GTGT Đủ ĐK Khấu Trừ</span>
                <div className="w-8 h-8 rounded-[var(--radius-md)] bg-emerald-50 flex items-center justify-center text-emerald-700 font-bold text-sm">
                  <i className="ph ph-check-fat"></i>
                </div>
              </div>
              <div className="text-lg font-bold text-emerald-700 font-mono mt-2">
                {formatVND(pinvTotals.sumDeductibleVat)} ₫
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Hạch toán vào TK 1331
              </div>
            </div>

            <div className="p-4 bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500">Rủi Ro Tiền Mặt &ge; 5Tr</span>
                <div className="w-8 h-8 rounded-[var(--radius-md)] bg-rose-50 flex items-center justify-center text-rose-700 font-bold text-sm">
                  <i className="ph ph-warning"></i>
                </div>
              </div>
              <div className="text-lg font-bold text-rose-700 font-mono mt-2">
                {pinvCashOverThresholdList.length} <span className="text-xs font-normal text-slate-500">hóa đơn</span>
              </div>
              <div className="text-[11px] text-rose-600 font-semibold mt-0.5">
                {pinvCashOverThresholdList.length > 0 ? 'Cần chuyển khoản để khấu trừ' : '✓ 100% an toàn thuế'}
              </div>
            </div>
          </div>

          {/* Bảng Danh Sách Hóa Đơn Đầu Vào */}
          <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <i className="ph ph-receipt text-teal-600"></i>
                <span>Danh Sách Hóa Đơn Mua Hàng & Chi Phí Mua Ngoài ({filteredPurchaseInvoices.length})</span>
              </h3>
              <div className="text-xs text-slate-500">
                Hiển thị chuẩn TT 99/2025 & Liên thông Kho Chứng Từ
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600  font-semibold border-b border-slate-200">
                    <th className="px-3 py-3">Ngày HĐ</th>
                    <th className="px-3 py-3">Ký Hiệu / Số HĐ</th>
                    <th className="px-3 py-3">Đơn Vị Bán (Nhà Cung Cấp)</th>
                    <th className="px-3 py-3">Loại CP & TK Nợ</th>
                    <th className="px-3 py-3 text-right">Tiền Chưa Thuế</th>
                    <th className="px-3 py-3 text-right">Thuế GTGT</th>
                    <th className="px-3 py-3 text-right">Tổng Thanh Toán</th>
                    <th className="px-3 py-3">Thanh Toán (TK Có)</th>
                    <th className="px-3 py-3 text-center">Trạng Thái</th>
                    <th className="px-3 py-3 text-center">Thao Tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredPurchaseInvoices.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-12 text-center text-slate-400">
                        <div className="flex flex-col items-center justify-center gap-2">
                          <i className="ph ph-receipt text-3xl text-slate-300"></i>
                          <span className="font-semibold text-slate-600">Chưa có hóa đơn mua vào nào trong kỳ đã chọn</span>
                          <span className="text-xs text-slate-400">Hãy bấm "Import Hóa Đơn XML Mua Vào" hoặc "+ Nhập Tay Hóa Đơn" bên trên.</span>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    filteredPurchaseInvoices.map((inv) => {
                      const isCashOver = Number(inv.total_amount || 0) >= nonCashThreshold && (inv.payment_status === 'PAID_CASH_VP' || inv.payment_status === 'PAID_CASH_STATION');
                      return (
                        <tr key={inv.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="px-3 py-2.5 font-mono whitespace-nowrap">{inv.invoice_date}</td>
                          <td className="px-3 py-2.5 font-mono font-bold whitespace-nowrap">
                            <div className="text-teal-700">{inv.serial}</div>
                            <div className="text-slate-900">{inv.invoice_no}</div>
                          </td>
                          <td className="px-3 py-2.5 max-w-[220px]">
                            <div className="font-bold text-slate-900 truncate" title={inv.seller_name}>{inv.seller_name}</div>
                            <div className="font-mono text-slate-500 text-[11px]">MST: {inv.seller_tax_code}</div>
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="px-2 py-0.5 rounded font-bold text-[11px] bg-slate-100 text-slate-800">
                              TK {inv.debit_account || '641'}
                            </span>
                            <div className="text-slate-500 text-[11px] truncate max-w-[150px]" title={inv.description}>
                              {inv.description}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums font-mono font-semibold text-slate-900">
                            {formatVND(inv.pre_tax_amount)} ₫
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums font-mono">
                            <div className="font-bold text-teal-700">{formatVND(inv.vat_amount)} ₫</div>
                            <div className="text-[11px]">
                              {inv.vat_deductible ? (
                                <span className="text-emerald-700 font-bold">Khấu trừ ({inv.vat_rate}%)</span>
                              ) : (
                                <span className="text-rose-600 font-bold">K.Khấu trừ</span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums font-mono font-bold text-slate-900">
                            <div>{formatVND(inv.total_amount)} ₫</div>
                            {isCashOver && (
                              <span className="px-1.5 py-0.2 rounded bg-rose-100 text-rose-800 text-[11px] font-bold block mt-0.5">
                                Tiền mặt &ge; 5tr!
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="text-[11px] font-bold text-slate-800">
                              {inv.payment_status === 'UNPAID_331' ? 'Treo nợ 331' : inv.payment_status === 'PAID_BANK' ? 'Chuyển khoản NH' : 'Tiền mặt'}
                            </div>
                            <div className="text-[11px] font-mono text-slate-500">
                              Có TK {inv.payment_account || '331'}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-center whitespace-nowrap">
                            {inv.doc_status === 'POSTED' ? (
                              <div>
                                <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                                  ✓ Đã ghi sổ TT99
                                </span>
                                {inv.voucher_no && (
                                  <div className="text-[11px] font-mono text-teal-700 font-bold mt-0.5">
                                    {inv.voucher_no}
                                  </div>
                                )}
                                {inv.synced_tank_delivery && (
                                  <span className="px-1.5 py-0.5 rounded text-[11px] font-bold bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30 block mt-1">
                                    ✓ Đã đồng bộ Kho & Sổ 1561
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                                Dự thảo (Chưa ghi sổ)
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-center whitespace-nowrap">
                            <div className="flex items-center justify-center gap-1.5">
                              {inv.doc_status === 'POSTED' ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setPreviewVoucherNo(inv.voucher_no)}
                                    className="px-2 py-1 bg-teal-50 hover:bg-teal-100 text-teal-700 rounded-lg text-[11px] font-bold transition-colors"
                                    title="Xem & In Chứng từ gốc A4"
                                  >
                                    Xem Phiếu
                                  </button>
                                  {(() => {
                                    const isFa = inv.expense_type === 'FIXED_ASSET_211' || inv.debit_account === '211';
                                    const isPrepaid = inv.expense_type === 'PREPAID_242' || inv.debit_account === '242';
                                    if (!isFa && !isPrepaid) return null;
                                    const isLinked = isFa
                                      ? (fixedAssets || []).some((a) => a.source_invoice_id === inv.id || a.source_invoice_id === inv.invoice_no)
                                      : (prepaidTools || []).some((c) => c.source_invoice_id === inv.id || c.source_invoice_id === inv.invoice_no);
                                    if (isLinked) {
                                      return (
                                        <span className="px-1.5 py-0.5 rounded text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                                          ✓ Sổ {isFa ? 'TSCĐ' : '242'}
                                        </span>
                                      );
                                    }
                                    return (
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          const payload = {
                                            name: inv.description || inv.seller_name,
                                            station_id: inv.station_code || 'HSP-CH01',
                                            start_date: inv.invoice_date || getTodayVN(),
                                            original_cost: Number(inv.pre_tax_amount || 0),
                                            source_invoice_id: inv.invoice_no || String(inv.id),
                                            useful_months: isFa ? 60 : 12,
                                            expense_account: inv.station_code === 'VP' ? '642' : '641',
                                          };
                                          if (isFa) {
                                            await addFixedAsset(payload);
                                            setPinvActionBanner(`✓ Đã ghi tăng vào Sổ Tài sản Cố định (TK 211) từ hóa đơn ${inv.invoice_no}!`);
                                          } else {
                                            await addPrepaidTool(payload);
                                            setPinvActionBanner(`✓ Đã ghi tăng vào Sổ Chi phí Trả trước & CCDC (TK 242) từ hóa đơn ${inv.invoice_no}!`);
                                          }
                                          setTimeout(() => setPinvActionBanner(''), 6000);
                                        }}
                                        className="px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded-lg text-[11px] font-bold border border-amber-200 flex items-center gap-1 transition-colors"
                                        title="Ghi tăng ngay vào Sổ TSCĐ/242"
                                      >
                                        <i className="ph ph-plus-circle"></i> Sổ {isFa ? 'TSCĐ' : '242'}
                                      </button>
                                    );
                                  })()}
                                  {!isPeriodLocked(inv.invoice_date) && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setUnlockingPinvId(inv.id);
                                        setUnlockPinvReason('');
                                        setShowUnlockPinvModal(true);
                                      }}
                                      className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[11px] font-bold transition-colors"
                                      title="Mở khóa để chỉnh sửa lại thông tin"
                                    >
                                      Mở Khóa
                                    </button>
                                  )}
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handlePostPinv(inv.id)}
                                    className="px-2.5 py-1 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-[11px] font-bold transition-colors"
                                    title="Hạch toán ghi sổ TT99 & Tạo chứng từ vào Kho"
                                  >
                                    Ghi Sổ TT99
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleOpenPinvModal(inv)}
                                    className="p-1 text-slate-500 hover:text-slate-800 rounded-lg hover:bg-slate-100"
                                    title="Chỉnh sửa hóa đơn"
                                  >
                                    <i className="ph ph-pencil-simple text-sm"></i>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeletePinv(inv.id)}
                                    className="p-1 text-rose-500 hover:text-rose-800 rounded-lg hover:bg-rose-50"
                                    title="Xóa hóa đơn"
                                  >
                                    <i className="ph ph-trash text-sm"></i>
                                  </button>
                                </>
                              )}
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

          {/* Modal Nhập / Chỉnh Sửa Hóa Đơn Mua Vào */}
          {showPinvModal && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 overflow-y-auto">
              <div className="bg-white rounded-[var(--radius-lg)] max-w-2xl w-full p-6 border border-slate-100 space-y-4 my-8">
                <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                  <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                    <i className="ph ph-file-plus text-teal-600"></i>
                    <span>{editingPinv ? 'Chỉnh Sửa Hóa Đơn Đầu Vào' : 'Nhập Hóa Đơn / Chi Phí Mua Ngoài Mới'}</span>
                  </h3>
                  <button type="button" onClick={() => setShowPinvModal(false)} className="text-slate-400 hover:text-slate-700">
                    <i className="ph ph-x text-lg"></i>
                  </button>
                </div>

                {/* Form fields */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Ký Hiệu Mẫu Số</label>
                    <input
                      type="text"
                      required
                      placeholder="VD: 1C26TPL"
                      value={pinvForm.serial}
                      onChange={(e) => setPinvForm({ ...pinvForm, serial: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Số Hóa Đơn (7 chữ số)</label>
                    <input
                      type="text"
                      required
                      placeholder="VD: 0012540"
                      value={pinvForm.invoice_no}
                      onChange={(e) => setPinvForm({ ...pinvForm, invoice_no: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Ngày Hóa Đơn</label>
                    <input
                      type="date"
                      required
                      value={pinvForm.invoice_date}
                      onChange={(e) => setPinvForm({ ...pinvForm, invoice_date: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] font-semibold"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-600 mb-1">Tên Đơn Vị Bán (Nhà Cung Cấp)</label>
                    <input
                      type="text"
                      required
                      placeholder="VD: TỔNG CÔNG TY DẦU VIỆT NAM (PVOIL)..."
                      value={pinvForm.seller_name}
                      onChange={(e) => setPinvForm({ ...pinvForm, seller_name: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] font-bold"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Mã Số Thuế Người Bán</label>
                    <input
                      type="text"
                      required
                      placeholder="VD: 0300555450"
                      value={pinvForm.seller_tax_code}
                      onChange={(e) => setPinvForm({ ...pinvForm, seller_tax_code: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-600 mb-1">Địa Chỉ Người Bán</label>
                    <input
                      type="text"
                      placeholder="Địa chỉ trụ sở ghi trên hóa đơn..."
                      value={pinvForm.seller_address}
                      onChange={(e) => setPinvForm({ ...pinvForm, seller_address: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)]"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Thuộc Cửa Hàng / Trạm</label>
                    <select
                      value={pinvForm.station_code}
                      onChange={(e) => setPinvForm({ ...pinvForm, station_code: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] font-semibold"
                    >
                      <option value="VP">Khối Văn Phòng</option>
                      {stations.map((s) => (
                        <option key={s.id} value={s.station_code}>{s.station_code}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Phân Loại Chi Phí</label>
                    <select
                      value={pinvForm.expense_type}
                      onChange={(e) => {
                        const type = e.target.value;
                        const defaultAcc = type === 'FUEL_INVENTORY' ? '1561' : type === 'FREIGHT_1562' ? '1562' : type === 'OPERATING_641' ? '641' : type === 'ADMIN_642' ? '642' : type === 'PREPAID_242' ? '242' : type === 'FIXED_ASSET_211' ? '211' : type === 'TOOLS_153' ? '153' : '811';
                        setPinvForm({ ...pinvForm, expense_type: type, debit_account: defaultAcc });
                      }}
                      className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] font-semibold"
                    >
                      <option value="OPERATING_641">Chi phí Trạm bán lẻ (641)</option>
                      <option value="ADMIN_642">Chi phí Quản lý VP (642)</option>
                      <option value="FUEL_INVENTORY">Nhiên liệu nhập kho (1561)</option>
                      <option value="FREIGHT_1562">Cước vận chuyển xăng dầu (1562)</option>
                      <option value="PREPAID_242">Chi phí Trả trước (242)</option>
                      <option value="FIXED_ASSET_211">Tài sản Cố định (211)</option>
                      <option value="TOOLS_153">Công cụ dụng cụ (153)</option>
                      <option value="OTHER">Chi phí khác (811)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Tài Khoản Nợ</label>
                    <select
                      value={pinvForm.debit_account}
                      onChange={(e) => setPinvForm({ ...pinvForm, debit_account: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-teal-700"
                    >
                      {TT99_CHART_OF_ACCOUNTS.map((a) => (
                        <option key={a.code} value={a.code}>TK {a.code} - {a.name}</option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-3">
                    <label className="block font-semibold text-slate-600 mb-1">Diễn Giải Hàng Hóa / Dịch Vụ</label>
                    <input
                      type="text"
                      required
                      placeholder="VD: Tiền điện thắp sáng và vận hành trụ bơm kỳ T11/2026..."
                      value={pinvForm.description}
                      onChange={(e) => setPinvForm({ ...pinvForm, description: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] font-medium"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Tiền Chưa Thuế (VNĐ)</label>
                    <CurrencyInput
                      min={0}
                      required
                      value={pinvForm.pre_tax_amount}
                      onChange={(pre) => {
                        const vat = Math.round(pre * (pinvForm.vat_rate / 100));
                        setPinvForm({ ...pinvForm, pre_tax_amount: pre, vat_amount: vat, total_amount: pre + vat });
                      }}
                      className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Thuế Suất GTGT</label>
                    <select
                      value={pinvForm.vat_rate}
                      onChange={(e) => {
                        const rate = Number(e.target.value || 0);
                        const vat = Math.round(Number(pinvForm.pre_tax_amount || 0) * (rate / 100));
                        setPinvForm({ ...pinvForm, vat_rate: rate, vat_amount: vat, total_amount: Number(pinvForm.pre_tax_amount || 0) + vat });
                      }}
                      className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] font-bold"
                    >
                      <option value={10}>Thuế suất 10% (Chuẩn)</option>
                      <option value={8}>Thuế suất 8% (Giảm 2%)</option>
                      <option value={0}>Thuế suất 0% / Miễn thuế</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Tổng Thanh Toán (VNĐ)</label>
                    <input
                      type="text"
                      readOnly
                      value={`${formatVND(pinvForm.total_amount)} ₫`}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-slate-900 text-right"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Phương Thức Thanh Toán</label>
                    <select
                      value={pinvForm.payment_status}
                      onChange={(e) => {
                        const pStatus = e.target.value;
                        const pAcc = pStatus === 'PAID_BANK' ? '1121.VCB' : pStatus.startsWith('PAID_CASH') ? '1111-VP' : '331';
                        setPinvForm({ ...pinvForm, payment_status: pStatus, payment_account: pAcc });
                      }}
                      className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] font-bold"
                    >
                      <option value="UNPAID_331">Chưa thanh toán (Treo công nợ 331)</option>
                      <option value="PAID_BANK">Đã thanh toán Chuyển khoản (1121)</option>
                      <option value="PAID_CASH_VP">Đã chi Tiền mặt VP (1111-VP)</option>
                      <option value="PAID_CASH_STATION">Đã chi Tiền mặt Trạm (1111-CH)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Tài Khoản Có (Nguồn chi)</label>
                    <select
                      value={pinvForm.payment_account}
                      onChange={(e) => setPinvForm({ ...pinvForm, payment_account: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-emerald-700"
                    >
                      <option value="331">331 - Phải trả cho người bán</option>
                      <option value="1121.VCB">1121.VCB - Ngân hàng Vietcombank</option>
                      <option value="1121.ACB">1121.ACB - Ngân hàng Á Châu</option>
                      <option value="1121.MB">1121.MB - Ngân hàng Quân Đội</option>
                      <option value="1111-VP">1111-VP - Tiền mặt tại Quỹ Văn phòng</option>
                      <option value="1111-CH01">1111-CH01 - Tiền mặt Trạm 01 Tô Ký</option>
                      <option value="1111-CH02">1111-CH02 - Tiền mặt Trạm 02 Thiên An</option>
                    </select>
                  </div>
                </div>

                {/* Cảnh báo đỏ động nếu chọn tiền mặt và tiền >= 5 triệu */}
                {pinvForm.total_amount >= nonCashThreshold && (pinvForm.payment_status === 'PAID_CASH_VP' || pinvForm.payment_status === 'PAID_CASH_STATION') && (
                  <div className="p-3.5 rounded-[var(--radius-md)] bg-rose-50 border border-rose-300 text-rose-900 text-xs space-y-2">
                    <div className="font-bold flex items-center gap-1.5 text-rose-800">
                      <i className="ph ph-shield-warning text-base text-rose-600"></i>
                      <span>CẢNH BÁO: Hóa đơn từ 5.000.000 ₫ thanh toán tiền mặt KHÔNG đủ điều kiện khấu trừ thuế GTGT (1331) & có rủi ro loại trừ thuế TNDN (B4)!</span>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap pt-1">
                      <button
                        type="button"
                        onClick={() => setPinvForm({ ...pinvForm, vat_deductible: false, tax_non_deductible_b4: true })}
                        className="px-2.5 py-1 bg-rose-700 text-white rounded-lg font-bold text-[11px]"
                      >
                        Tắt Khấu Trừ & Gắn Cờ B4
                      </button>
                      <button
                        type="button"
                        onClick={() => setPinvForm({ ...pinvForm, payment_status: 'UNPAID_331', payment_account: '331' })}
                        className="px-2.5 py-1 bg-white border border-rose-300 text-rose-800 rounded-lg font-bold text-[11px]"
                      >
                        Đổi sang Chưa thanh toán 331
                      </button>
                      <button
                        type="button"
                        onClick={() => setPinvForm({ ...pinvForm, payment_status: 'PAID_BANK', payment_account: '1121.VCB' })}
                        className="px-2.5 py-1 bg-white border border-rose-300 text-rose-800 rounded-lg font-bold text-[11px]"
                      >
                        Đổi sang Chuyển khoản 1121
                      </button>
                    </div>
                  </div>
                )}

                {/* Các cờ pháp lý */}
                <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] space-y-2 text-xs">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pinvForm.vat_deductible}
                      onChange={(e) => setPinvForm({ ...pinvForm, vat_deductible: e.target.checked })}
                      className="rounded text-teal-600 focus:ring-teal-500"
                    />
                    <span className="font-semibold text-slate-800">
                      Đủ điều kiện khấu trừ thuế GTGT đầu vào (Hạch toán Nợ TK 1331)
                    </span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pinvForm.tax_non_deductible_b4}
                      onChange={(e) => setPinvForm({ ...pinvForm, tax_non_deductible_b4: e.target.checked })}
                      className="rounded text-amber-600 focus:ring-amber-500"
                    />
                    <span className="font-semibold text-slate-800 flex items-center gap-1">
                      <span>Loại trừ khỏi chi phí hợp lý khi tính thuế TNDN (Chỉ tiêu B4)</span>
                      <span className="text-slate-400 font-normal">(VD: không có chứng từ thanh toán không dùng tiền mặt, phạt, tiếp khách vượt định mức...)</span>
                    </span>
                  </label>
                </div>

                {/* Nút thao tác */}
                <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setShowPinvModal(false)}
                    className="px-4 py-2 border border-slate-200 text-slate-600 rounded-[var(--radius-md)] text-xs font-bold hover:bg-slate-50"
                  >
                    Hủy Bỏ
                  </button>
                  <button
                    type="button"
                    onClick={handleSavePinvForm}
                    className="px-5 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-xs font-bold"
                  >
                    {editingPinv ? 'Lưu Thay Đổi' : 'Lưu Hóa Đơn'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Modal Mở Khóa Hóa Đơn Đã Ghi Sổ */}
          {showUnlockPinvModal && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
              <div className="bg-white rounded-[var(--radius-lg)] max-w-md w-full p-6 border border-slate-100 space-y-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-[var(--radius-md)] bg-amber-50 text-amber-700 flex items-center justify-center font-bold text-lg">
                    <i className="ph ph-lock-key-open"></i>
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Mở Khóa Hóa Đơn Đầu Vào</h3>
                    <p className="text-xs text-slate-500">Hóa đơn sẽ chuyển về Dự thảo, chứng từ trên sổ sách sẽ tạm thời gỡ bỏ</p>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Lý do mở khóa (Bắt buộc lưu vết kiểm toán):
                  </label>
                  <textarea
                    rows={3}
                    required
                    placeholder="VD: Điều chỉnh sai sót tiền thuế GTGT / Đổi phương thức thanh toán sang chuyển khoản..."
                    value={unlockPinvReason}
                    onChange={(e) => setUnlockPinvReason(e.target.value)}
                    className="w-full p-3 border border-slate-200 rounded-[var(--radius-md)] text-xs"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowUnlockPinvModal(false)}
                    className="px-4 py-2 border border-slate-200 text-slate-600 rounded-[var(--radius-md)] text-xs font-bold"
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmUnlockPinv}
                    className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-[var(--radius-md)] text-xs font-bold"
                  >
                    Xác Nhận Mở Khóa
                  </button>
                </div>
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
                <div className="h-20"></div>
                <p className="font-bold text-base">{chiefAccName}</p>
              </div>
              <div>
                <p className="font-bold ">TỔNG GIÁM ĐỐC</p>
                <p className="italic text-xs">(Ký, họ tên, đóng dấu)</p>
                <div className="h-20"></div>
                <p className="font-bold text-base">{dirName}</p>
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

      {/* MODAL IN TỜ KHAI THUẾ 01/GTGT KHỔ A4 (NOTE 4 & TT 99) */}
      {showVatA4Modal && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 p-4 sm:p-6 flex items-center justify-center">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95">
            {/* Top Toolbar */}
            <div className="flex items-center justify-between p-4 border-b border-slate-200 bg-slate-50 print:hidden">
              <div className="flex items-center gap-2">
                <i className="ph ph-printer text-[var(--teal)] text-lg"></i>
                <h3 className="font-bold text-slate-900 text-sm">
                  Xem Trước Bản In Tờ Khai Thuế GTGT (Mẫu 01/GTGT - Khổ A4)
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-4 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all"
                >
                  <i className="ph ph-printer text-base"></i>
                  <span>In Tờ Khai (A4)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowVatA4Modal(false)}
                  className="px-3 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-xl text-xs font-semibold transition-colors"
                >
                  Đóng
                </button>
              </div>
            </div>

            {/* Printable Content */}
            <div className="overflow-y-auto p-8 text-black text-xs leading-normal print:p-0 print:m-0 print:border-none print: bg-white">
              <PrintCompanyHeader
                voucherCode="Mẫu số 01/GTGT"
                legalRef="Ban hành kèm theo TT 80/2021/TT-BTC & TT 99/2025/TT-BTC"
                className="mb-4"
              />

              <div className="text-center space-y-1 mb-6">
                <div className="text-[11pt] font-bold uppercase tracking-wider">
                  CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM
                </div>
                <div className="text-[10pt] font-semibold underline underline-offset-4">
                  Độc lập - Tự do - Hạnh phúc
                </div>
                <h2 className="text-[14pt] font-bold uppercase pt-3 text-black">
                  TỜ KHAI THUẾ GIÁ TRỊ GIA TĂNG
                </h2>
                <p className="text-[10pt] italic">
                  (Áp dụng đối với người nộp thuế tính thuế theo phương pháp khấu trừ)
                </p>
                <p className="text-[10pt] font-bold text-black pt-1">
                  Kỳ tính thuế: {vatPeriodType === 'QUARTER' ? vatQuarter : `Tháng ${taxPeriod.split('-')[1]} năm ${taxPeriod.split('-')[0]}`}
                </p>
              </div>

              {/* Thông tin đơn vị */}
              <div className="space-y-1 mb-4 text-[10pt]">
                <p><b>[01] Người nộp thuế:</b> {companyLegalName}</p>
                <p><b>[02] Mã số thuế:</b> {companyTaxCode}</p>
                <p><b>[03] Địa chỉ:</b> {companyAddress}</p>
                <p><b>[04] Ngành nghề kinh doanh:</b> Bán buôn, bán lẻ xăng dầu và mỡ nhờn</p>
              </div>

              {/* Bảng kê chỉ tiêu */}
              <table className="w-full text-left border-collapse border border-black text-[9.5pt] mb-6">
                <thead>
                  <tr className="bg-slate-100 text-center font-bold border-b border-black">
                    <th className="p-2 border-r border-black w-10">STT</th>
                    <th className="p-2 border-r border-black">Chỉ Tiêu Tờ Khai</th>
                    <th className="p-2 border-r border-black w-14">Mã</th>
                    <th className="p-2 border-r border-black text-right w-36">Giá Trị HHDV (VNĐ)</th>
                    <th className="p-2 text-right w-36">Thuế GTGT (VNĐ)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black">
                  <tr>
                    <td className="p-1.5 text-center border-r border-black">1</td>
                    <td className="p-1.5 border-r border-black">Không phát sinh hoạt động mua, bán trong kỳ</td>
                    <td className="p-1.5 text-center font-bold border-r border-black">[21]</td>
                    <td className="p-1.5 text-right border-r border-black font-mono">-</td>
                    <td className="p-1.5 text-right font-mono">-</td>
                  </tr>
                  <tr>
                    <td className="p-1.5 text-center border-r border-black">2</td>
                    <td className="p-1.5 border-r border-black">Thuế GTGT còn được khấu trừ kỳ trước chuyển sang</td>
                    <td className="p-1.5 text-center font-bold border-r border-black">[22]</td>
                    <td className="p-1.5 text-right border-r border-black font-mono">-</td>
                    <td className="p-1.5 text-right font-mono font-bold">{formatVND(vatReturnSummary.box22)}</td>
                  </tr>
                  <tr className="bg-slate-50 font-bold">
                    <td className="p-1.5 text-center border-r border-black">3</td>
                    <td className="p-1.5 border-r border-black uppercase" colSpan={4}>
                      A. HÀNG HÓA, DỊCH VỤ MUA VÀO TRONG KỲ
                    </td>
                  </tr>
                  <tr>
                    <td className="p-1.5 text-center border-r border-black"></td>
                    <td className="p-1.5 pl-4 border-r border-black">Giá trị của hàng hóa, dịch vụ mua vào</td>
                    <td className="p-1.5 text-center font-bold border-r border-black">[23]</td>
                    <td className="p-1.5 text-right border-r border-black font-mono font-bold">{formatVND(vatReturnSummary.box23)}</td>
                    <td className="p-1.5 text-right font-mono">-</td>
                  </tr>
                  <tr>
                    <td className="p-1.5 text-center border-r border-black"></td>
                    <td className="p-1.5 pl-4 border-r border-black">Thuế GTGT của hàng hóa, dịch vụ mua vào</td>
                    <td className="p-1.5 text-center font-bold border-r border-black">[24]</td>
                    <td className="p-1.5 text-right border-r border-black font-mono">-</td>
                    <td className="p-1.5 text-right font-mono font-bold">{formatVND(vatReturnSummary.box24)}</td>
                  </tr>
                  <tr className="font-bold">
                    <td className="p-1.5 text-center border-r border-black"></td>
                    <td className="p-1.5 pl-4 border-r border-black">Tổng số thuế GTGT được khấu trừ kỳ này</td>
                    <td className="p-1.5 text-center border-r border-black">[25]</td>
                    <td className="p-1.5 text-right border-r border-black font-mono">-</td>
                    <td className="p-1.5 text-right font-mono">{formatVND(vatReturnSummary.box25)}</td>
                  </tr>
                  <tr className="bg-slate-50 font-bold">
                    <td className="p-1.5 text-center border-r border-black">4</td>
                    <td className="p-1.5 border-r border-black uppercase" colSpan={4}>
                      B. HÀNG HÓA, DỊCH VỤ BÁN RA TRONG KỲ
                    </td>
                  </tr>
                  <tr>
                    <td className="p-1.5 text-center border-r border-black"></td>
                    <td className="p-1.5 pl-4 border-r border-black">Hàng hóa, dịch vụ bán ra không chịu thuế (KCT)</td>
                    <td className="p-1.5 text-center font-bold border-r border-black">[26]</td>
                    <td className="p-1.5 text-right border-r border-black font-mono">{formatVND(vatReturnSummary.box26)}</td>
                    <td className="p-1.5 text-right font-mono">-</td>
                  </tr>
                  <tr>
                    <td className="p-1.5 text-center border-r border-black"></td>
                    <td className="p-1.5 pl-4 border-r border-black">Hàng hóa, dịch vụ bán ra chịu thuế suất 0%</td>
                    <td className="p-1.5 text-center font-bold border-r border-black">[27]</td>
                    <td className="p-1.5 text-right border-r border-black font-mono">{formatVND(vatReturnSummary.box27)}</td>
                    <td className="p-1.5 text-right font-mono">-</td>
                  </tr>
                  <tr>
                    <td className="p-1.5 text-center border-r border-black"></td>
                    <td className="p-1.5 pl-4 border-r border-black">Hàng hóa, dịch vụ bán ra chịu thuế suất 5%</td>
                    <td className="p-1.5 text-center font-bold border-r border-black">[28]/[29]</td>
                    <td className="p-1.5 text-right border-r border-black font-mono">{formatVND(vatReturnSummary.box28)}</td>
                    <td className="p-1.5 text-right font-mono">{formatVND(vatReturnSummary.box29)}</td>
                  </tr>
                  <tr>
                    <td className="p-1.5 text-center border-r border-black"></td>
                    <td className="p-1.5 pl-4 border-r border-black">Hàng hóa, dịch vụ bán ra chịu thuế suất 8% (NQ 43)</td>
                    <td className="p-1.5 text-center font-bold border-r border-black">[30]/[31]</td>
                    <td className="p-1.5 text-right border-r border-black font-mono">{formatVND(vatReturnSummary.box30)}</td>
                    <td className="p-1.5 text-right font-mono">{formatVND(vatReturnSummary.box31)}</td>
                  </tr>
                  <tr>
                    <td className="p-1.5 text-center border-r border-black"></td>
                    <td className="p-1.5 pl-4 border-r border-black font-semibold">Hàng hóa, dịch vụ bán ra chịu thuế suất 10% (Xăng dầu)</td>
                    <td className="p-1.5 text-center font-bold border-r border-black">[32]/[33]</td>
                    <td className="p-1.5 text-right border-r border-black font-mono font-bold">{formatVND(vatReturnSummary.box32)}</td>
                    <td className="p-1.5 text-right font-mono font-bold">{formatVND(vatReturnSummary.box33)}</td>
                  </tr>
                  <tr>
                    <td className="p-1.5 text-center border-r border-black"></td>
                    <td className="p-1.5 pl-4 border-r border-black">Hàng hóa, dịch vụ bán ra không tính thuế (KKKNT)</td>
                    <td className="p-1.5 text-center font-bold border-r border-black">[32a]</td>
                    <td className="p-1.5 text-right border-r border-black font-mono">{formatVND(vatReturnSummary.box32a)}</td>
                    <td className="p-1.5 text-right font-mono">-</td>
                  </tr>
                  <tr className="bg-slate-100 font-bold">
                    <td className="p-1.5 text-center border-r border-black"></td>
                    <td className="p-1.5 border-r border-black uppercase">Tổng Doanh Thu & Thuế Bán Ra</td>
                    <td className="p-1.5 text-center border-r border-black">[34]/[35]</td>
                    <td className="p-1.5 text-right border-r border-black font-mono">{formatVND(vatReturnSummary.box34)}</td>
                    <td className="p-1.5 text-right font-mono">{formatVND(vatReturnSummary.box35)}</td>
                  </tr>
                  <tr className="bg-slate-50 font-bold">
                    <td className="p-1.5 text-center border-r border-black">5</td>
                    <td className="p-1.5 border-r border-black uppercase" colSpan={4}>
                      C. NGHĨA VỤ THUẾ GIÁ TRỊ GIA TĂNG PHÁT SINH
                    </td>
                  </tr>
                  <tr>
                    <td className="p-1.5 text-center border-r border-black"></td>
                    <td className="p-1.5 pl-4 border-r border-black">Thuế GTGT phát sinh trong kỳ ([35] - [25])</td>
                    <td className="p-1.5 text-center font-bold border-r border-black">[36]</td>
                    <td className="p-1.5 text-right border-r border-black font-mono">-</td>
                    <td className="p-1.5 text-right font-mono font-bold">{formatVND(vatReturnSummary.box36)}</td>
                  </tr>
                  <tr className="font-bold border-t border-black bg-slate-100">
                    <td className="p-2 text-center border-r border-black">6</td>
                    <td className="p-2 border-r border-black">Thuế GTGT còn phải nộp trong kỳ ([36] - [22])</td>
                    <td className="p-2 text-center font-bold border-r border-black">[40]</td>
                    <td className="p-2 text-right border-r border-black font-mono">-</td>
                    <td className="p-2 text-right font-mono text-[10.5pt]">{formatVND(vatReturnSummary.box40)}</td>
                  </tr>
                  <tr className="font-bold border-t border-black bg-slate-100">
                    <td className="p-2 text-center border-r border-black">7</td>
                    <td className="p-2 border-r border-black">Thuế GTGT còn được khấu trừ chuyển kỳ sau ([22] - [36])</td>
                    <td className="p-2 text-center font-bold border-r border-black">[43]</td>
                    <td className="p-2 text-right border-r border-black font-mono">-</td>
                    <td className="p-2 text-right font-mono text-[10.5pt]">{formatVND(vatReturnSummary.box43)}</td>
                  </tr>
                </tbody>
              </table>

              {/* Chữ ký 3 bên */}
              <div className="grid grid-cols-3 gap-4 text-center mt-8 pt-4">
                <div className="space-y-1">
                  <p className="font-bold uppercase text-[9.5pt]">NGƯỜI LẬP BIỂU</p>
                  <p className="text-[8.5pt] italic text-slate-600">(Ký, ghi rõ họ tên)</p>
                  <div className="h-16"></div>
                  <p className="font-semibold text-[9.5pt]">{preparerName}</p>
                </div>
                <div className="space-y-1">
                  <p className="font-bold uppercase text-[9.5pt]">KẾ TOÁN TRƯỞNG</p>
                  <p className="text-[8.5pt] italic text-slate-600">(Ký, ghi rõ họ tên)</p>
                  <div className="h-16"></div>
                  <p className="font-semibold text-[9.5pt]">{chiefAccName}</p>
                </div>
                <div className="space-y-1">
                  <p className="font-bold uppercase text-[9.5pt]">NGƯỜI ĐẠI DIỆN PHÁP LUẬT</p>
                  <p className="text-[8.5pt] italic text-slate-600">(Ký, đóng dấu & họ tên)</p>
                  <div className="h-16"></div>
                  <p className="font-semibold text-[9.5pt]">{dirName}</p>
                </div>
              </div>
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

      {/* MODAL DRILL-DOWN 1 CHẠM XEM CHỨNG TỪ GỐC */}
      <VoucherPreviewModal
        isOpen={Boolean(previewVoucherNo)}
        voucherNo={previewVoucherNo}
        onClose={() => setPreviewVoucherNo(null)}
      />
    </div>
  );
}
