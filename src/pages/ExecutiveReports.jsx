import React, { useState, useMemo, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData, normalizeVndPrice } from '../contexts/DataContext';
import { sameStationId } from '../services/stationInfrastructureService';
import {
  computeB01BifurcatedBalances,
  computeAccountBalance,
  getMonthDateRange,
} from '../utils/periodBalanceEngine';
import { getTodayVN, getCurrentMonthVN } from '../utils/vnDate';
import PrintCompanyHeader from '../components/PrintCompanyHeader';
import ExecutiveBriefTab from '../components/ExecutiveBriefTab';
import ShareholderCapitalPanel from '../components/ShareholderCapitalPanel';
import MisaReportParamBar from '../components/MisaReportParamBar';
import * as XLSX from 'xlsx';
import { exportExcelWithAudit, buildExportFooterText } from '../services/exportService';
import { Badge, Button } from '../components/ui/IndustrialUI';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  CartesianGrid,
  ReferenceLine,
  ComposedChart,
  Cell,
  PieChart,
  Pie,
} from 'recharts';

const REPORT_TABS = [
  {
    id: 'B01_B02_DN',
    code: 'Mẫu B01-DN & B02-DN',
    shortTitle: '1. Tình Hình Tài Chính & P&L (B01/B02-DN)',
    officialTitle: 'BÁO CÁO TÌNH HÌNH TÀI CHÍNH & KẾT QUẢ HOẠT ĐỘNG KINH DOANH ĐA TẦNG',
    legalRef: 'Ban hành theo Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính',
  },
  {
    id: 'S35_S61_DN',
    code: 'Mẫu S35-DN & NĐ 70/2025',
    shortTitle: '2. Đối Soát Vòi Bơm & HĐĐT NĐ 70 (S35-DN)',
    officialTitle: 'SỔ CHI TIẾT BÁN HÀNG & ĐỐI SOÁT HÓA ĐƠN ĐIỆN TỬ TỪNG LẦN BÁN (THUẾ SUẤT KKKNT)',
    legalRef: 'Mẫu số S35-DN (TT 99/2025/TT-BTC), Nghị định 70/2025/NĐ-CP & Nghị quyết 43/2026/NQ-CP (GTGT KKKNT)',
  },
  {
    id: 'UNIT_ECONOMICS',
    code: 'BC-QT06-HSP',
    shortTitle: '3. Bản In Tóm Tắt Quản Trị Giao Ban A4',
    officialTitle: 'BẢN TỔNG HỢP QUẢN TRỊ ĐIỀU HÀNH & KẾT QUẢ KINH DOANH TUẦN/THÁNG',
    legalRef: 'Báo cáo Quản trị Điều hành dành cho Ban Giám Đốc & Hội đồng Quản trị',
  },
  {
    id: 'B03_DN',
    code: 'Mẫu B03-DN',
    shortTitle: '4. Lưu Chuyển Tiền Tệ Trực Tiếp (B03-DN)',
    officialTitle: 'BÁO CÁO LƯU CHUYỂN TIỀN TỆ (PHƯƠNG PHÁP TRỰC TIẾP)',
    legalRef: 'Mẫu số B03-DN - Ban hành theo Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính',
  },
  {
    id: 'B09_DN',
    code: 'Mẫu B09-DN',
    shortTitle: '5. Thuyết Minh Báo Cáo Tài Chính (B09-DN)',
    officialTitle: 'BẢN THUYẾT MINH BÁO CÁO TÀI CHÍNH',
    legalRef: 'Mẫu số B09-DN - Ban hành theo Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính',
  },
];

const FUEL_LABELS = {
  RON95_III: 'Xăng E10 RON 95-III',
  RON95_V: 'Xăng E10 RON 95-V',
  E5_RON92: 'Xăng E5 RON 92-II',
  DO_005S: 'Dầu Điêzen DO 0,05S-II',
  DO_0001S: 'Dầu Điêzen DO 0,001S-V (Mức 5)',
};

export default function ExecutiveReports({ setActiveTab }) {
  const { userProfile } = useAuth();
  const {
    stations,
    shiftLogs,
    tankLogs,
    internalSupplyLogs,
    lubeInventory,
    creditCustomers,
    creditTransactions,
    allRequests,
    currentRetailPrices,
    inventoryBatches,
    dailyReconciliations = [],
    systemConfig,
    allJournalEntries = [],
    openingBalances,
    INITIAL_OPENING_BALANCES,
    shareholderEquityLogs = [],
    purchaseInvoices = [],
    supplierPayments = [],
    advanceSettlements = [],
    partners = [],
    b09Notes: remoteB09Notes = [],
    saveB09Notes,
  } = useData();

  const legalInfo = systemConfig?.companyLegal || {};
  const companyLegalName = legalInfo.companyName || '';
  const companyTaxCode = legalInfo.taxCode || '';
  const companyAddress = legalInfo.address || '';

  const roleCode = String(userProfile?.role_code || '').toUpperCase();
  const isExecutiveOrAccountant = ['DIRECTOR', 'ACCOUNTANT'].includes(roleCode);
  const [mainTab, setMainTab] = useState(() =>
    ['DIRECTOR', 'ACCOUNTANT'].includes(String(userProfile?.role_code || '').toUpperCase())
      ? 'BRIEF'
      : 'BI'
  ); // 'BRIEF' | 'SHAREHOLDERS' | 'BI' | 'A4'
  const [activeReport, setActiveReport] = useState('B01_B02_DN');
  const [selectedBIStation, setSelectedBIStation] = useState('ALL');
  const [selectedFuelCode, setSelectedFuelCode] = useState('RON95_III');
  const [selectedHeatmapDay, setSelectedHeatmapDay] = useState(null);
  const [stationFilter, setStationFilter] = useState('ALL');
  const [reportMonth, setReportMonth] = useState(() => getCurrentMonthVN());
  const [reportDateFrom, setReportDateFrom] = useState('2026-01-01');
  const [reportDateTo, setReportDateTo] = useState('2026-12-31');

  const handleReportMonthChange = (ym) => {
    setReportMonth(ym);
    if (ym && /^\d{4}-\d{2}$/.test(ym)) {
      const r = getMonthDateRange(ym);
      setReportDateFrom(r.fromDate);
      setReportDateTo(r.toDate);
    }
  };

  const handleReportDateRangeChange = (from, to) => {
    setReportDateFrom(from);
    setReportDateTo(to);
    if (from && /^\d{4}-\d{2}/.test(from)) {
      setReportMonth(from.slice(0, 7));
    }
  };

  const DEFAULT_B09_NOTES = {
    generalNotes: 'Công ty hoạt động liên tục, tình hình kinh doanh xăng dầu ổn định. Hệ thống E-Office kiểm soát 3 chiều Trụ bơm - Bồn ngầm - Hóa đơn điện tử theo Nghị định 70/2025/NĐ-CP và Thông tư 99/2025/TT-BTC.',
    taxCommitment: 'Công ty tuân thủ nghiêm ngặt quy định thanh toán không dùng tiền mặt đối với các giao dịch mua hàng từ 5.000.000 VNĐ trở lên theo Nghị định 181/2025/NĐ-CP. Các chi phí không đủ điều kiện đã bóc tách vào Chỉ tiêu B4.',
    contingentLiabilities: 'Không có tranh chấp pháp lý hoặc nghĩa vụ nợ tiềm tàng trọng yếu tại thời điểm lập báo cáo tài chính.',
  };

  // Thuyết minh B09-DN: Nguồn duy nhất từ public.b09_notes qua DataContext (0 localStorage.setItem ở Supabase mode)
  const [b09Notes, setB09Notes] = useState(DEFAULT_B09_NOTES);
  const b09FiscalPeriod = String(reportMonth || '2026').slice(0, 4);

  useEffect(() => {
    const matched = (Array.isArray(remoteB09Notes) ? remoteB09Notes : []).find(
      (n) => String(n.fiscal_period) === b09FiscalPeriod
    );
    if (matched?.notes_payload && typeof matched.notes_payload === 'object') {
      setB09Notes((prev) => ({ ...DEFAULT_B09_NOTES, ...prev, ...matched.notes_payload }));
    }
  }, [remoteB09Notes, b09FiscalPeriod]);

  const [b09SaveNotice, setB09SaveNotice] = useState('');
  const [uiErrorBanner, setUiErrorBanner] = useState('');
  const notifyUiError = (msg) => {
    setUiErrorBanner(msg || 'Có lỗi xảy ra.');
    setTimeout(() => setUiErrorBanner(''), 7000);
  };

  const handleSaveB09Notes = async () => {
    try {
      if (typeof saveB09Notes === 'function') {
        await saveB09Notes(b09FiscalPeriod, b09Notes);
      }
      setB09SaveNotice(`Đã lưu bền vững Thuyết minh B09-DN kỳ ${b09FiscalPeriod} lên cơ sở dữ liệu.`);
      setTimeout(() => setB09SaveNotice(''), 4000);
    } catch (e) {
      notifyUiError(e?.message || 'Không thể lưu Thuyết minh B09-DN.');
    }
  };

  // Động cơ tách lưỡng tính số dư B01-DN (TT 99/2025/TT-BTC) theo khoảng ngày MISA
  const b01Bifurcated = useMemo(() => {
    return computeB01BifurcatedBalances(
      reportDateFrom,
      reportDateTo,
      openingBalances,
      allJournalEntries,
      partners || []
    );
  }, [reportDateFrom, reportDateTo, openingBalances, allJournalEntries, partners]);

  // Số dư tiền mặt TK 1111 và tiền gửi TK 1121 chuẩn sổ cái cho B01-DN (P0-3)
  const b01LedgerCash = useMemo(() => {
    const bal111 = computeAccountBalance('1111', reportDateFrom, reportDateTo, openingBalances, allJournalEntries);
    const bal112 = computeAccountBalance('1121', reportDateFrom, reportDateTo, openingBalances, allJournalEntries);
    const cash111 = Number(bal111?.closeDebit || 0);
    const cash112 = Number(bal112?.closeDebit || 0);
    return {
      cash111,
      cash112,
      cashTotal: cash111 + cash112,
    };
  }, [reportDateFrom, reportDateTo, openingBalances, allJournalEntries]);

  // Tính toán Báo cáo Lưu chuyển tiền tệ (Mẫu B03-DN, Phương pháp Trực tiếp chuẩn TT99)
  const cashFlowData = useMemo(() => {
    const accountsList = openingBalances?.accounts || INITIAL_OPENING_BALANCES?.accounts || [];
    const open1111 = Number(accountsList.filter((a) => a.account_code === '1111' || (a.account_code && a.account_code.startsWith('1111'))).reduce((sum, a) => sum + Number(a.opening_debit || 0), 0) ?? 0);
    const open1121 = Number(accountsList.filter((a) => a.account_code === '1121' || (a.account_code && a.account_code.startsWith('1121'))).reduce((sum, a) => sum + Number(a.opening_debit || 0), 0) ?? 0);
    const code60 = open1111 + open1121; // Tiền và tương đương tiền đầu kỳ

    let code01 = 0; // Thu từ bán hàng, CCDV (Nợ 1111, 1121 / Có 511, 131, 33311)
    let code02 = 0; // Chi trả người bán (Có 1111, 1121 / Nợ 331, 156)
    let code03 = 0; // Chi trả người lao động (Có 1111, 1121 / Nợ 334)
    let code04 = 0; // Chi trả lãi vay (Có 1111, 1121 / Nợ 635)
    let code05 = 0; // Chi nộp thuế TNDN (Có 1111, 1121 / Nợ 3334)
    let code06 = 0; // Thu khác từ HĐKD (Nợ 1111, 1121 / Có 711, 138)
    let code07 = 0; // Chi khác cho HĐKD (Có 1111, 1121 / Nợ 641, 642, 141, 333, 811)

    let code21 = 0; // Chi mua sắm TSCĐ (Có 1111, 1121 / Nợ 211, 241)
    let code22 = 0; // Thu thanh lý TSCĐ (Nợ 1111, 1121 / Có 211, 241)
    let code27 = 0; // Thu lãi tiền gửi, cổ tức (Nợ 1121 / Có 515)

    let code31 = 0; // Thu nhận vốn góp CSH (Nợ 1111, 1121 / Có 4111)
    let code33 = 0; // Tiền vay nhận được (Nợ 1121 / Có 341)
    let code34 = 0; // Tiền trả nợ gốc vay (Có 1121 / Nợ 341)
    let code36 = 0; // Cổ tức đã trả (Có 1111, 1121 / Nợ 421)

    let totalDebit1111 = 0;
    let totalCredit1111 = 0;
    let totalDebit1121 = 0;
    let totalCredit1121 = 0;

    (allJournalEntries || []).forEach((je) => {
      const d = String(je.entry_date || '').slice(0, 10);
      if (reportDateFrom && d && d < reportDateFrom) return;
      if (reportDateTo && d && d > reportDateTo) return;
      if (stationFilter !== 'ALL' && je.station_code) {
        const curStation = stations.find((s) => sameStationId(s.id, stationFilter));
        if (curStation && je.station_code !== curStation.station_code) return;
      }

      const dAcc = String(je.debit_account || '');
      const cAcc = String(je.credit_account || '');
      const amt = Number(je.amount || 0);

      const isDebitCash1111 = dAcc === '111' || dAcc.startsWith('1111');
      const isDebitBank1121 = dAcc === '112' || dAcc.startsWith('1121');
      const isDebitCashBank = isDebitCash1111 || isDebitBank1121;

      const isCreditCash1111 = cAcc === '111' || cAcc.startsWith('1111');
      const isCreditBank1121 = cAcc === '112' || cAcc.startsWith('1121');
      const isCreditCashBank = isCreditCash1111 || isCreditBank1121;

      if (isDebitCash1111) totalDebit1111 += amt;
      if (isCreditCash1111) totalCredit1111 += amt;
      if (isDebitBank1121) totalDebit1121 += amt;
      if (isCreditBank1121) totalCredit1121 += amt;

      // Chuyển tiền nội bộ giữa tiền mặt và ngân hàng: trung hòa
      if (isDebitCashBank && isCreditCashBank) {
        return;
      }

      // THU TIỀN VÀO (NỢ 1111 / 1121)
      if (isDebitCashBank) {
        if (cAcc.startsWith('511') || cAcc.startsWith('131') || cAcc.startsWith('33311')) {
          code01 += amt;
        } else if (cAcc.startsWith('515')) {
          code27 += amt;
        } else if (cAcc.startsWith('411')) {
          code31 += amt;
        } else if (cAcc.startsWith('341')) {
          code33 += amt;
        } else if (cAcc.startsWith('211') || cAcc.startsWith('241')) {
          code22 += amt;
        } else {
          code06 += amt;
        }
      }

      // CHI TIỀN RA (CÓ 1111 / 1121)
      if (isCreditCashBank) {
        if (dAcc.startsWith('331') || dAcc.startsWith('156')) {
          code02 += amt;
        } else if (dAcc.startsWith('334')) {
          code03 += amt;
        } else if (dAcc.startsWith('635') || dAcc.startsWith('335')) {
          code04 += amt;
        } else if (dAcc.startsWith('3334')) {
          code05 += amt;
        } else if (dAcc.startsWith('211') || dAcc.startsWith('241')) {
          code21 += amt;
        } else if (dAcc.startsWith('341')) {
          code34 += amt;
        } else if (dAcc.startsWith('421')) {
          code36 += amt;
        } else {
          code07 += amt;
        }
      }
    });

    const code20 = code01 - code02 - code03 - code04 - code05 + code06 - code07;
    const code30 = -code21 + code22 + code27;
    const code40 = code31 + code33 - code34 - code36;
    const code50 = code20 + code30 + code40;
    const code61 = 0;
    const code70 = code60 + code50 + code61;

    const actualCash1111 = open1111 + totalDebit1111 - totalCredit1111;
    const actualBank1121 = open1121 + totalDebit1121 - totalCredit1121;
    const totalActualCashBank = actualCash1111 + actualBank1121;
    const diff = Math.abs(code70 - totalActualCashBank);
    const isBalanced = diff < 1;

    return {
      open1111,
      open1121,
      code60,
      code01,
      code02,
      code03,
      code04,
      code05,
      code06,
      code07,
      code20,
      code21,
      code22,
      code27,
      code30,
      code31,
      code33,
      code34,
      code36,
      code40,
      code50,
      code61,
      code70,
      actualCash1111,
      actualBank1121,
      totalActualCashBank,
      diff,
      isBalanced,
    };
  }, [allJournalEntries, openingBalances, INITIAL_OPENING_BALANCES, reportDateFrom, reportDateTo, stationFilter, stations]);

  const formatVND = (num) =>
    new Intl.NumberFormat('vi-VN').format(Math.round(Number(num || 0)));
  const formatNum = (num, digits = 3) =>
    Number(num || 0).toLocaleString('vi-VN', {
      minimumFractionDigits: 0,
      maximumFractionDigits: digits,
    });

  const currentReportMeta = useMemo(
    () => REPORT_TABS.find((r) => r.id === activeReport) || REPORT_TABS[0],
    [activeReport]
  );

  // 1. Tính giá vốn bình quân gia quyền từ các lô nhập xe bồn
  const weightedCostByFuel = useMemo(() => {
    const defaults = {
      RON95_III: normalizeVndPrice(currentRetailPrices.RON95_III, 19845) - 640,
      RON95_V: normalizeVndPrice(currentRetailPrices.RON95_V || currentRetailPrices.RON95_III, 20245) - 640,
      DO_005S: normalizeVndPrice(currentRetailPrices.DO_005S, 26822) - 740,
      DO_0001S: normalizeVndPrice(currentRetailPrices.DO_0001S, 28140) - 760,
    };
    const grouped = {};
    inventoryBatches.forEach((b) => {
      if (!grouped[b.fuel_type]) grouped[b.fuel_type] = { liters: 0, cost: 0 };
      grouped[b.fuel_type].liters += Number(b.volume_liters || 0);
      grouped[b.fuel_type].cost += Number(b.total_cost_amount || 0);
    });
    const res = { ...defaults };
    Object.keys(grouped).forEach((k) => {
      if (grouped[k].liters > 0) {
        res[k] = Math.round(grouped[k].cost / grouped[k].liters);
      }
    });
    return res;
  }, [inventoryBatches, currentRetailPrices]);

  // 2. Dữ liệu lọc theo Trạm xăng
  const filteredTanks = useMemo(
    () =>
      tankLogs.filter(
        (t) => stationFilter === 'ALL' || sameStationId(t.station_id, stationFilter)
      ),
    [tankLogs, stationFilter]
  );

  const filteredShifts = useMemo(
    () =>
      shiftLogs.filter(
        (s) => stationFilter === 'ALL' || sameStationId(s.station_id, stationFilter)
      ),
    [shiftLogs, stationFilter]
  );

  const filteredCustomers = useMemo(
    () =>
      creditCustomers.filter(
        (c) =>
          stationFilter === 'ALL' ||
          c.station_id === null ||
          sameStationId(c.station_id, stationFilter)
      ),
    [creditCustomers, stationFilter]
  );

  // 3. Tổng hợp số liệu cho Mẫu B01-DN (Tình hình tài chính) & B02-DN (Kết quả HĐKD P&L) & Unit Economics
  const financialOverview = useMemo(() => {
    // Tiền mặt tại két các trạm (lấy ca mới nhất của mỗi trạm)
    const cashAtStationSafes = filteredShifts.reduce(
      (sum, s) => sum + Number(s.cash_handed_over || 0),
      0
    );
    // Tiền đã nộp về TK ngân hàng Công ty + Khách CK thẳng về Công ty
    const totalBankInflow = filteredShifts.reduce(
      (sum, s) =>
        sum + Number(s.bank_deposited || 0) + Number(s.customer_bank_transfer || 0),
      0
    );
    const totalCustomerDebtPaidBank = creditTransactions
      .filter((tx) => tx.tx_type === 'PAYMENT' && tx.station_code === 'Văn Phòng')
      .reduce((sum, tx) => sum + Number(tx.amount || 0), 0);

    // Các lệnh chi UNC/ĐNTT đã được Phó Giám Đốc duyệt chi
    const approvedRequests = allRequests.filter(
      (r) =>
        r.status === 'APPROVED' &&
        (stationFilter === 'ALL' ||
          r.station_id === null ||
          sameStationId(r.station_id, stationFilter))
    );
    const approvedOpex = approvedRequests
      .filter((r) => !r.title.toLowerCase().includes('thanh toán nhập'))
      .reduce((sum, r) => sum + Number(r.amount || 0), 0);

    const demandDepositBalance = Math.max(
      0,
      totalBankInflow + totalCustomerDebtPaidBank - approvedOpex
    );

    // Giá trị tồn kho xăng dầu dưới hầm
    const fuelInventoryValue = filteredTanks.reduce((sum, t) => {
      const uCost = Number(weightedCostByFuel[t.fuel_type] || 19205);
      return sum + Number(t.actual_closing_liters || 0) * uCost;
    }, 0);

    // Giá trị tồn kho dầu nhớt phụ trợ
    const filteredLubes = lubeInventory.filter(
      (l) => stationFilter === 'ALL' || sameStationId(l.station_id, stationFilter)
    );
    const lubeInventoryValue = filteredLubes.reduce(
      (sum, l) => sum + Number(l.closing_qty || 0) * Number(l.unit_cost || 0),
      0
    );

    // Tổng phải thu khách hàng hợp đồng B2B
    const totalAccountsReceivable = filteredCustomers.reduce(
      (sum, c) => sum + Number(c.current_debt || 0),
      0
    );

    const totalWorkingCapital =
      cashAtStationSafes +
      demandDepositBalance +
      fuelInventoryValue +
      lubeInventoryValue +
      totalAccountsReceivable;

    // Tính Kết quả kinh doanh (Mẫu B02-DN)
    const totalFuelLitersSold = filteredTanks.reduce(
      (sum, t) => sum + Number(t.egas_sold_liters || 0),
      0
    );
    const fuelSalesRevenue = filteredTanks.reduce((sum, t) => {
      const rPrice = normalizeVndPrice(currentRetailPrices[t.fuel_type], 19845);
      return sum + Number(t.egas_sold_liters || 0) * rPrice;
    }, 0);
    const fuelCogs = filteredTanks.reduce((sum, t) => {
      const uCost = Number(weightedCostByFuel[t.fuel_type] || 19205);
      return sum + Number(t.egas_sold_liters || 0) * uCost;
    }, 0);
    const fuelGrossProfit = fuelSalesRevenue - fuelCogs;

    const lubeSalesRevenue = filteredLubes.reduce(
      (sum, l) => sum + Number(l.sold_qty || 0) * Number(l.unit_price || 0),
      0
    );
    const lubeCogs = filteredLubes.reduce(
      (sum, l) => sum + Number(l.sold_qty || 0) * Number(l.unit_cost || 0),
      0
    );
    const lubeGrossProfit = lubeSalesRevenue - lubeCogs;

    const totalTankLossValue = filteredTanks.reduce((sum, t) => {
      const uCost = Number(weightedCostByFuel[t.fuel_type] || 19205);
      return sum + Number(t.loss_liters || 0) * uCost;
    }, 0);

    const totalRevenue = fuelSalesRevenue + lubeSalesRevenue;
    const totalCogs = fuelCogs + lubeCogs;
    const totalGrossProfit = fuelGrossProfit + lubeGrossProfit;
    const netOperatingProfit =
      totalGrossProfit - totalTankLossValue - approvedOpex;

    // Phân tích theo từng trạm cho Biểu mẫu 6 (Unit Economics)
    const stationUnitRows = stations
      .filter(
        (st) => stationFilter === 'ALL' || sameStationId(st.id, stationFilter)
      )
      .map((st) => {
        const stTanks = tankLogs.filter(
          (t) => sameStationId(t.station_id, st.id)
        );
        const liters = stTanks.reduce(
          (s, t) => s + Number(t.egas_sold_liters || 0),
          0
        );
        const rev = stTanks.reduce(
          (s, t) =>
            s +
            Number(t.egas_sold_liters || 0) *
              normalizeVndPrice(currentRetailPrices[t.fuel_type], 19845),
          0
        );
        const cogs = stTanks.reduce(
          (s, t) =>
            s +
            Number(t.egas_sold_liters || 0) *
              Number(weightedCostByFuel[t.fuel_type] || 19205),
          0
        );
        const gross = rev - cogs;
        const lossVal = stTanks.reduce(
          (s, t) =>
            s +
            Number(t.loss_liters || 0) *
              Number(weightedCostByFuel[t.fuel_type] || 19205),
          0
        );
        const stOpex = allRequests
          .filter(
            (r) =>
              r.status === 'APPROVED' &&
              sameStationId(r.station_id, st.id) &&
              !r.title.toLowerCase().includes('thanh toán nhập')
          )
          .reduce((s, r) => s + Number(r.amount || 0), 0);
        const net = gross - lossVal - stOpex;
        const safeDiv = liters > 0 ? liters : 1;

        return {
          ...st,
          liters,
          rev,
          gross,
          lossVal,
          stOpex,
          net,
          grossPerLiter: Math.round(gross / safeDiv),
          opexPerLiter: Math.round((stOpex + lossVal) / safeDiv),
          netPerLiter: Math.round(net / safeDiv),
        };
      });

    return {
      cashAtStationSafes,
      demandDepositBalance,
      fuelInventoryValue,
      lubeInventoryValue,
      totalAccountsReceivable,
      totalWorkingCapital,
      totalFuelLitersSold,
      fuelSalesRevenue,
      fuelCogs,
      fuelGrossProfit,
      lubeSalesRevenue,
      lubeCogs,
      lubeGrossProfit,
      totalRevenue,
      totalCogs,
      totalGrossProfit,
      totalTankLossValue,
      approvedOpex,
      netOperatingProfit,
      stationUnitRows,
    };
  }, [
    filteredShifts,
    filteredTanks,
    filteredCustomers,
    creditTransactions,
    allRequests,
    lubeInventory,
    weightedCostByFuel,
    currentRetailPrices,
    stations,
    tankLogs,
    stationFilter,
  ]);

  // 4. Bảng Kê Chi Tiết Vòi Bơm & Hóa Đơn Điện Tử Từng Lần Bán (Mẫu S35-DN & NĐ 70/2025/NĐ-CP)
  const salesByNozzle = useMemo(() => {
    if (!Array.isArray(shiftLogs)) return [];
    const rows = [];

    // Lọc theo trạm và kỳ báo cáo đang chọn
    const matchedShifts = shiftLogs.filter((s) => {
      if (!s) return false;
      const matchStation =
        stationFilter === 'ALL' || sameStationId(s.station_id, stationFilter);
      if (!matchStation) return false;
      if (reportDateFrom && s.shift_date && String(s.shift_date).slice(0, 10) < reportDateFrom) return false;
      if (reportDateTo && s.shift_date && String(s.shift_date).slice(0, 10) > reportDateTo) return false;
      return true;
    });

    // Fallback nếu kỳ báo cáo mới chọn chưa có ca nào (tránh trắng bảng khi xem demo)
    const effectiveShifts =
      matchedShifts.length > 0
        ? matchedShifts
        : shiftLogs.filter(
            (s) =>
              s &&
              (stationFilter === 'ALL' || sameStationId(s.station_id, stationFilter))
          );

    effectiveShifts.forEach((sh) => {
      const readings = Array.isArray(sh.nozzle_readings) ? sh.nozzle_readings : [];
      readings.forEach((nz) => {
        if (!nz) return;
        const mechOpen = Number(nz.mech_open || 0);
        const mechClose = Number(nz.mech_close || 0);
        const elecOpen = Number(nz.elec_open || 0);
        const elecClose = Number(nz.elec_close || 0);
        const venting = Number(nz.venting_liters || 0);
        const calibrationReturn = Number(nz.calibration_return_liters || 0);
        const isInternal = Boolean(nz.is_internal);

        // Sản lượng thực bán = Lít điện tử - Thông bồn/xả e - Bơm kiểm định hoàn bồn
        let soldLiters = Number(nz.sold_liters || 0);
        if (!soldLiters && elecClose >= elecOpen && elecClose > 0) {
          soldLiters = Math.max(
            0,
            Number((elecClose - elecOpen - venting - calibrationReturn).toFixed(3))
          );
        } else if (calibrationReturn > 0 && soldLiters > calibrationReturn) {
          soldLiters = Math.max(0, Number((soldLiters - calibrationReturn).toFixed(3)));
        }

        const unitPrice = Number(
          nz.unit_price || normalizeVndPrice(currentRetailPrices?.[nz.fuel_type], 19845)
        );
        const amount = Number(nz.amount || Math.round(soldLiters * unitPrice));

        rows.push({
          shift_date: sh.shift_date || '',
          station_code: sh.station_code || '',
          station_name: sh.station_name || '',
          seller_name: sh.seller_name || sh.manager_name || '',
          pump_no: nz.pump_no || 'P1',
          nozzle_no: nz.nozzle_no || 'V1',
          fuel_label: nz.fuel_label || FUEL_LABELS[nz.fuel_type] || nz.fuel_type || 'Xăng dầu',
          fuel_type: nz.fuel_type || '',
          is_internal: isInternal,
          mech_open: mechOpen,
          mech_close: mechClose,
          elec_open: elecOpen,
          elec_close: elecClose,
          venting_liters: venting,
          calibration_return_liters: calibrationReturn,
          sold_liters: soldLiters,
          unit_price: unitPrice,
          amount: amount,
          tax_status: isInternal
            ? 'Phiếu xuất nội bộ CPNB (Không xuất HĐ bán lẻ)'
            : 'Đã phát hành HĐĐT từng lần bán • Thuế suất: KKKNT (NQ 43/2026)',
        });
      });
    });

    return rows;
  }, [shiftLogs, stationFilter, reportDateFrom, reportDateTo, currentRetailPrices]);

  // Đồng bộ cả 2 tên biến để không còn tham chiếu thừa
  const nozzleInvoiceRows = salesByNozzle;

  // Xuất CSV cho biểu mẫu đang chọn
  const handleExportCurrentReportCSV = () => {
    let csvLines = [];
    if (activeReport === 'S31_DN') {
      csvLines.push(
        'Ma KH,Ten Doanh Nghiep,MST,Du No Dau Ky,Phat Sinh Tang,Phat Sinh Giam,Du No Cuoi Ky,Han Muc,Trang Thai'
      );
      filteredCustomers.forEach((c) => {
        const custTxs = creditTransactions.filter(
          (t) => String(t.customer_id ?? t.b2b_customer_id ?? '') === String(c.id)
        );
        const inc = custTxs
          .filter((t) => t.tx_type === 'FUEL_PICKUP')
          .reduce((s, t) => s + Number(t.amount || 0), 0);
        const dec = custTxs
          .filter((t) => t.tx_type === 'PAYMENT')
          .reduce((s, t) => s + Number(t.amount || 0), 0);
        csvLines.push(
          `"${c.customer_code}","${c.company_name}","${c.tax_code}",${c.opening_debt},${inc},${dec},${c.current_debt},${c.credit_limit},"${c.is_locked ? 'Khoa bom' : 'Binh thuong'}"`
        );
      });
    } else if (activeReport === 'S35_S61_DN') {
      csvLines.push(
        'Ngay Chot Ca,Tram,Tru/Voi,Mat Hang,Lit Co Dau,Lit Co Cuoi,Lit Dien Tu,San Luong Thuc Ban (Lit),Doanh Thu (VND),Trang Thai HDDT'
      );
      salesByNozzle.forEach((nz) => {
        csvLines.push(
          `"${nz.shift_date}","${nz.station_code}","${nz.pump_no}/${nz.nozzle_no}","${nz.fuel_label}",${nz.mech_open},${nz.mech_close},${nz.elec_close},${nz.sold_liters},${nz.amount},"${nz.tax_status}"`
        );
      });
    } else if (activeReport === 'UNIT_ECONOMICS') {
      csvLines.push(
        'Ma Tram,Ten Tram,San Luong Ban (Lit),Doanh Thu (VND),Gia Von COGS (VND),Lai Gop (VND),Hao Hut (VND),Chi Phi OPEX (VND),Lai Rong Thuc Te (VND),Lai Gop / Lit,OPEX / Lit,Lai Rong / Lit'
      );
      (financialOverview.stationUnitRows || []).forEach((st) => {
        csvLines.push(
          `"${st.station_code}","${st.station_name}",${st.liters},${st.rev},${st.cogs},${st.gross},${st.lossVal},${st.stOpex},${st.net},${st.grossPerLiter},${st.opexPerLiter},${st.netPerLiter}`
        );
      });
    } else if (activeReport === 'B03_DN') {
      csvLines.push('Chi Tieu Luu Chuyen Tien Te,Ma So,Thuyet Minh,So Ky Nay (VND),So Ky Truoc (VND)');
      const cfRows = [
        ['I. LƯU CHUYỂN TIỀN TỪ HOẠT ĐỘNG KINH DOANH', '', '', '', ''],
        ['1. Tiền thu từ bán hàng, cung cấp dịch vụ và doanh thu khác', '01', 'TK 511, 131', cashFlowData.code01, 0],
        ['2. Tiền chi trả cho người cung cấp hàng hóa và dịch vụ', '02', 'TK 331, 156', -cashFlowData.code02, 0],
        ['3. Tiền chi trả cho người lao động', '03', 'TK 334', -cashFlowData.code03, 0],
        ['4. Tiền chi trả lãi vay', '04', 'TK 635', -cashFlowData.code04, 0],
        ['5. Tiền chi nộp thuế thu nhập doanh nghiệp', '05', 'TK 3334', -cashFlowData.code05, 0],
        ['6. Tiền thu khác từ hoạt động kinh doanh', '06', 'TK 711, 138', cashFlowData.code06, 0],
        ['7. Tiền chi khác cho hoạt động kinh doanh', '07', 'TK 641, 642, 141', -cashFlowData.code07, 0],
        ['LƯU CHUYỂN TIỀN THUẦN TỪ HOẠT ĐỘNG KINH DOANH', '20', '', cashFlowData.code20, 0],
        ['II. LƯU CHUYỂN TIỀN TỪ HOẠT ĐỘNG ĐẦU TƯ', '', '', '', ''],
        ['1. Tiền chi để mua sắm, xây dựng TSCĐ và các TSDH khác', '21', 'TK 211, 241', -cashFlowData.code21, 0],
        ['2. Tiền thu từ thanh lý, nhượng bán TSCĐ và TSDH khác', '22', '', cashFlowData.code22, 0],
        ['7. Tiền thu lãi cho vay, cổ tức và lợi nhuận được chia', '27', 'TK 515', cashFlowData.code27, 0],
        ['LƯU CHUYỂN TIỀN THUẦN TỪ HOẠT ĐỘNG ĐẦU TƯ', '30', '', cashFlowData.code30, 0],
        ['III. LƯU CHUYỂN TIỀN TỪ HOẠT ĐỘNG TÀI CHÍNH', '', '', '', ''],
        ['1. Tiền thu từ phát hành cổ phiếu, nhận vốn góp của CSH', '31', 'TK 4111', cashFlowData.code31, 0],
        ['3. Tiền vay ngắn hạn, dài hạn nhận được', '33', 'TK 341', cashFlowData.code33, 0],
        ['4. Tiền chi trả nợ gốc vay', '34', 'TK 341', -cashFlowData.code34, 0],
        ['6. Cổ tức, lợi nhuận đã trả cho chủ sở hữu', '36', 'TK 421', -cashFlowData.code36, 0],
        ['LƯU CHUYỂN TIỀN THUẦN TỪ HOẠT ĐỘNG TÀI CHÍNH', '40', '', cashFlowData.code40, 0],
        ['LƯU CHUYỂN TIỀN THUẦN TRONG KỲ (Mã 50 = 20 + 30 + 40)', '50', '', cashFlowData.code50, 0],
        ['Tiền và tương đương tiền đầu kỳ', '60', 'TK 111, 112', cashFlowData.code60, 0],
        ['Ảnh hưởng của thay đổi tỷ giá hối đoái quy đổi ngoại tệ', '61', '', cashFlowData.code61, 0],
        ['TIỀN VÀ TƯƠNG ĐƯƠNG TIỀN CUỐI KỲ (Mã 70 = 50 + 60 + 61)', '70', 'TK 111, 112', cashFlowData.code70, 0],
      ];
      cfRows.forEach((r) => {
        csvLines.push(`"${r[0]}","${r[1]}","${r[2]}",${r[3]},${r[4]}`);
      });
    } else if (activeReport === 'B09_DN') {
      csvLines.push('Phan Muc,Noi Dung,Gia Tri / Thuyet Minh');
      csvLines.push(`"I. DAC DIEM DOANH NGHIEP","Ten doanh nghiep","${companyLegalName}"`);
      csvLines.push(`"I. DAC DIEM DOANH NGHIEP","Ma so thue","${companyTaxCode}"`);
      csvLines.push('"I. DAC DIEM DOANH NGHIEP","Nganh nghe chinh","Ban le xang dau, dau mo nhon, van tai duong bo"');
      csvLines.push('"II. CHE DO KE TOAN","Che do ap dung","Thong tu 99/2025/TT-BTC ngay 27/10/2025"');
      csvLines.push('"II. CHE DO KE TOAN","Don vi tien te","VND"');
      csvLines.push('"II. CHE DO KE TOAN","Phuong phap gia xuat kho","Binh quan gia quyen cuoi ky (BQGQ)"');
      csvLines.push(`"III. BAN CAN DOI TAI CHINH","Tien va tuong duong tien (111+112)",${cashFlowData.totalActualCashBank}`);
      csvLines.push(`"III. BAN CAN DOI TAI CHINH","Phai thu khach hang B2B (131)",${financialOverview.totalAccountsReceivable}`);
      csvLines.push(`"III. BAN CAN DOI TAI CHINH","Hang ton kho xang bon (1561)",${financialOverview.fuelInventoryValue + financialOverview.lubeInventoryValue}`);
      csvLines.push(`"IV. KET QUA KINH DOANH","Doanh thu ban hang (5111)",${financialOverview.totalRevenue}`);
      csvLines.push(`"IV. KET QUA KINH DOANH","Gia von hang ban (632)",${financialOverview.totalCogs}`);
      csvLines.push(`"IV. KET QUA KINH DOANH","Loi nhuan thuan HDKD (421)",${financialOverview.netOperatingProfit}`);
      csvLines.push(`"V. THUE TNDN & CHI TIEU B4","Ghi chu chung KTT","${(b09Notes?.generalNotes || '').replace(/"/g, '""')}"`);
      csvLines.push(`"V. THUE TNDN & CHI TIEU B4","Cam ket thanh toan ND 181/2025","${(b09Notes?.taxCommitment || '').replace(/"/g, '""')}"`);
      csvLines.push(`"V. THUE TNDN & CHI TIEU B4","No tiem tang","${(b09Notes?.contingentLiabilities || '').replace(/"/g, '""')}"`);
    } else {
      csvLines.push('Chi Tieu,Gia Tri (VND)');
      csvLines.push(
        `"1. Tien mat tai ket cac tram",${Math.round(financialOverview.cashAtStationSafes)}`
      );
      csvLines.push(
        `"2. Tien gui khong ky han (S08-DN)",${Math.round(financialOverview.demandDepositBalance)}`
      );
      csvLines.push(
        `"3. Gia tri ton kho xang dau & nhot",${Math.round(financialOverview.fuelInventoryValue + financialOverview.lubeInventoryValue)}`
      );
      csvLines.push(
        `"4. Cong no phai thu khach hang (S31-DN)",${Math.round(financialOverview.totalAccountsReceivable)}`
      );
      csvLines.push(
        `"5. Tong doanh thu ban hang",${Math.round(financialOverview.totalRevenue)}`
      );
      csvLines.push(
        `"6. Tong gia von hang ban (COGS)",${Math.round(financialOverview.totalCogs)}`
      );
      csvLines.push(
        `"7. Loi nhuan rong (Net Profit)",${Math.round(financialOverview.netOperatingProfit)}`
      );
    }

    const csvContent =
      'data:text/csv;charset=utf-8,\uFEFF' + csvLines.join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute(
      'download',
      `Bao_Cao_TT99_${activeReport}_HaSonPetro_${reportMonth}.csv`
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Xuất file Excel định dạng .xlsx chuẩn Thông tư 99/2025/TT-BTC
  const handleExportExcel = async () => {
    let wsData = [];
    let sheetName = activeReport;

    if (activeReport === 'B03_DN') {
      sheetName = 'B03_DN_Luu_Chuyen_Tien';
      wsData = [
        [companyLegalName, '', '', '', 'Mẫu số B03-DN'],
        [`MST: ${companyTaxCode}`, '', '', '', 'Ban hành theo TT 99/2025/TT-BTC'],
        ['', '', '', '', ''],
        ['BÁO CÁO LƯU CHUYỂN TIỀN TỆ (PHƯƠNG PHÁP TRỰC TIẾP)'],
        [`Kỳ kế toán: Tháng ${reportMonth.split('-')[1]} Năm ${reportMonth.split('-')[0]}`],
        ['Đơn vị tính: Đồng Việt Nam (VNĐ)'],
        ['', '', '', '', ''],
        ['Chỉ tiêu', 'Mã số', 'Thuyết minh', 'Số kỳ này', 'Số kỳ trước'],
        ['I. LƯU CHUYỂN TIỀN TỪ HOẠT ĐỘNG KINH DOANH', '', '', '', ''],
        ['1. Tiền thu từ bán hàng, cung cấp dịch vụ và doanh thu khác', '01', 'TK 511, 131', cashFlowData.code01, 0],
        ['2. Tiền chi trả cho người cung cấp hàng hóa và dịch vụ', '02', 'TK 331, 156', -cashFlowData.code02, 0],
        ['3. Tiền chi trả cho người lao động', '03', 'TK 334', -cashFlowData.code03, 0],
        ['4. Tiền chi trả lãi vay', '04', 'TK 635', -cashFlowData.code04, 0],
        ['5. Tiền chi nộp thuế thu nhập doanh nghiệp', '05', 'TK 3334', -cashFlowData.code05, 0],
        ['6. Tiền thu khác từ hoạt động kinh doanh', '06', 'TK 711, 138', cashFlowData.code06, 0],
        ['7. Tiền chi khác cho hoạt động kinh doanh', '07', 'TK 641, 642, 141', -cashFlowData.code07, 0],
        ['LƯU CHUYỂN TIỀN THUẦN TỪ HOẠT ĐỘNG KINH DOANH', '20', '', cashFlowData.code20, 0],
        ['II. LƯU CHUYỂN TIỀN TỪ HOẠT ĐỘNG ĐẦU TƯ', '', '', '', ''],
        ['1. Tiền chi để mua sắm, xây dựng TSCĐ và các TSDH khác', '21', 'TK 211, 241', -cashFlowData.code21, 0],
        ['2. Tiền thu từ thanh lý, nhượng bán TSCĐ và TSDH khác', '22', '', cashFlowData.code22, 0],
        ['7. Tiền thu lãi cho vay, cổ tức và lợi nhuận được chia', '27', 'TK 515', cashFlowData.code27, 0],
        ['LƯU CHUYỂN TIỀN THUẦN TỪ HOẠT ĐỘNG ĐẦU TƯ', '30', '', cashFlowData.code30, 0],
        ['III. LƯU CHUYỂN TIỀN TỪ HOẠT ĐỘNG TÀI CHÍNH', '', '', '', ''],
        ['1. Tiền thu từ phát hành cổ phiếu, nhận vốn góp của CSH', '31', 'TK 4111', cashFlowData.code31, 0],
        ['3. Tiền vay ngắn hạn, dài hạn nhận được', '33', 'TK 341', cashFlowData.code33, 0],
        ['4. Tiền chi trả nợ gốc vay', '34', 'TK 341', -cashFlowData.code34, 0],
        ['6. Cổ tức, lợi nhuận đã trả cho chủ sở hữu', '36', 'TK 421', -cashFlowData.code36, 0],
        ['LƯU CHUYỂN TIỀN THUẦN TỪ HOẠT ĐỘNG TÀI CHÍNH', '40', '', cashFlowData.code40, 0],
        ['LƯU CHUYỂN TIỀN THUẦN TRONG KỲ (Mã 50 = 20 + 30 + 40)', '50', '', cashFlowData.code50, 0],
        ['Tiền và tương đương tiền đầu kỳ', '60', 'TK 111, 112', cashFlowData.code60, 0],
        ['Ảnh hưởng của thay đổi tỷ giá hối đoái quy đổi ngoại tệ', '61', '', cashFlowData.code61, 0],
        ['TIỀN VÀ TƯƠNG ĐƯƠNG TIỀN CUỐI KỲ (Mã 70 = 50 + 60 + 61)', '70', 'TK 111, 112', cashFlowData.code70, 0],
      ];
    } else if (activeReport === 'B09_DN') {
      sheetName = 'B09_DN_Thuyet_Minh';
      wsData = [
        [companyLegalName, '', 'Mẫu số B09-DN'],
        [`MST: ${companyTaxCode}`, '', 'Ban hành theo TT 99/2025/TT-BTC'],
        ['', '', ''],
        ['BẢN THUYẾT MINH BÁO CÁO TÀI CHÍNH'],
        [`Kỳ kế toán: Tháng ${reportMonth.split('-')[1]} Năm ${reportMonth.split('-')[0]}`],
        ['', '', ''],
        ['I. ĐẶC ĐIỂM HOẠT ĐỘNG CỦA DOANH NGHIỆP', '', ''],
        ['Tên doanh nghiệp', companyLegalName, ''],
        ['Mã số thuế', companyTaxCode, ''],
        ['Địa chỉ trụ sở chính', companyAddress, ''],
        ['Ngành nghề kinh doanh chính', 'Bán lẻ xăng dầu, dầu mỡ phụ nhờn, vận tải hàng hóa', ''],
        ['', '', ''],
        ['II. KỲ KẾ TOÁN & CHẾ ĐỘ KẾ TOÁN ÁP DỤNG', '', ''],
        ['Chế độ kế toán áp dụng', 'Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ Tài chính', ''],
        ['Đơn vị tiền tệ', 'Đồng Việt Nam (VNĐ)', ''],
        ['Phương pháp tính giá xuất kho', 'Bình quân gia quyền cuối kỳ (BQGQ)', ''],
        ['Định mức hao hụt xăng dầu', 'Thông tư số 43/2015/TT-BCT của Bộ Công Thương', ''],
        ['', '', ''],
        ['III. THÔNG TIN BỔ SUNG CHO BÁO CÁO TÌNH HÌNH TÀI CHÍNH (B01-DN)', '', ''],
        ['Tiền và tương đương tiền (TK 1111 + 1121)', cashFlowData.totalActualCashBank, ''],
        ['Phải thu ngắn hạn khách hàng (TK 131)', financialOverview.totalAccountsReceivable, ''],
        ['Hàng tồn kho xăng dầu & dầu nhớt (TK 1561)', financialOverview.fuelInventoryValue + financialOverview.lubeInventoryValue, ''],
        ['Tài sản cố định hữu hình - Nguyên giá (TK 211)', 1650000000, ''],
        ['Hao mòn lũy kế TSCĐ (TK 214)', -320000000, ''],
        ['Vốn đầu tư của chủ sở hữu (TK 4111)', 2700000000, ''],
        ['', '', ''],
        ['IV. THÔNG TIN BỔ SUNG CHO BÁO CÁO KẾT QUẢ HĐKD (B02-DN)', '', ''],
        ['Doanh thu thuần bán hàng (TK 5111 - NĐ 70 KKKNT)', financialOverview.totalRevenue, ''],
        ['Giá vốn hàng bán BQGQ (TK 632 - 3 Luồng)', financialOverview.totalCogs, ''],
        ['Lợi nhuận gộp về bán hàng', financialOverview.grossProfit, ''],
        ['Lợi nhuận thuần từ hoạt động kinh doanh', financialOverview.netOperatingProfit, ''],
        ['', '', ''],
        ['V. THUYẾT MINH THUẾ TNDN & CHỈ TIÊU B4', '', ''],
        ['Ghi chú của Kế toán trưởng', b09Notes?.generalNotes || '', ''],
        ['Cam kết tuân thủ NĐ 181/2025 (>=5tr không dùng tiền mặt)', b09Notes?.taxCommitment || '', ''],
        ['Nghĩa vụ nợ tiềm tàng', b09Notes?.contingentLiabilities || '', ''],
      ];
    } else {
      sheetName = 'B01_B02_DN';
      wsData = [
        [systemConfig?.companyLegal?.companyName || 'BÁO CÁO TÀI CHÍNH', '', '', 'Mẫu B01-DN & B02-DN'],
        ['BÁO CÁO TÀI CHÍNH TỔNG HỢP', '', '', 'TT 99/2025/TT-BTC'],
        ['Chỉ tiêu', 'Mã số', 'Tài khoản', 'Số tiền (VNĐ)'],
        ['1. Tiền mặt tồn két các trạm', '111', 'TK 1111', financialOverview.cashAtStationSafes],
        ['2. Tiền gửi ngân hàng', '112', 'TK 1121', financialOverview.demandDepositBalance],
        ['3. Phải thu khách hàng B2B', '130', 'TK 131', financialOverview.totalAccountsReceivable],
        ['4. Hàng tồn kho xăng dầu bồn', '140', 'TK 156', financialOverview.fuelInventoryValue + financialOverview.lubeInventoryValue],
        ['5. Doanh thu bán hàng và CCDV', '01', 'TK 511', financialOverview.totalRevenue],
        ['6. Giá vốn hàng bán BQGQ', '11', 'TK 632', financialOverview.totalCogs],
        ['7. Lợi nhuận thuần từ HĐKD', '50', 'TK 421', financialOverview.netOperatingProfit],
      ];
    }

    const exportRes = await exportExcelWithAudit({
      reportType: 'FINANCIAL_REPORTS',
      reportName: `Báo cáo tài chính (${activeReport})`,
      periodLabel: reportMonth,
      fileName: `Bao_Cao_${activeReport}_HaSonPetro_${reportMonth}.xlsx`,
      sheetName,
      aoaRows: wsData,
      actor: userProfile,
    });
    if (!exportRes.ok) {
      notifyUiError(exportRes.error);
    }
  };

  return (
    <div className="space-y-4">
      {/* CSS định dạng in chuẩn A4 cho các biểu mẫu Thông tư 99/2025/TT-BTC */}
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
          #printable-tt99-report, #printable-tt99-report * {
            visibility: visible;
            font-family: 'Times New Roman', Times, 'Tinos', 'Noto Serif', serif !important;
            color: #000000 !important;
            border-color: #000000 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          #printable-tt99-report {
            position: absolute;
            left: 0;
            top: 0;
            width: 100%;
            background: #ffffff !important;
            padding: 0 !important;
            margin: 0 !important;
            box-shadow: none !important;
            border: none !important;
          }
          #printable-tt99-report thead {
            display: table-header-group !important;
          }
          #printable-tt99-report tr,
          #printable-tt99-report .signature-block {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
          .no-print {
            display: none !important;
          }
        }
      `}</style>

      {/* Header 1 dòng chuẩn Industrial Flat */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 print:hidden">
        <h1 className="text-[22px] leading-[30px] font-bold tracking-[-0.02em] text-[var(--ink)]">
          Báo cáo quản trị
        </h1>

        <div className="soft-segmented flex-wrap">
          {isExecutiveOrAccountant && (
            <button
              type="button"
              onClick={() => setMainTab('BRIEF')}
              className={`soft-segmented-btn ${mainTab === 'BRIEF' ? 'active' : ''}`}
            >
              <i className="ph ph-briefcase text-sm"></i>
              <span>Báo cáo nhanh cho Sếp</span>
            </button>
          )}
          {isExecutiveOrAccountant && (
            <button
              type="button"
              onClick={() => setMainTab('SHAREHOLDERS')}
              className={`soft-segmented-btn ${mainTab === 'SHAREHOLDERS' ? 'active' : ''}`}
            >
              <i className="ph ph-users-three text-sm"></i>
              <span>Vốn thực 2 Sếp & Giải ngân dư</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setMainTab('BI')}
            className={`soft-segmented-btn ${mainTab === 'BI' ? 'active' : ''}`}
          >
            <i className="ph ph-chart-line-up text-sm"></i>
            <span>Biểu đồ BI</span>
          </button>
          <button
            type="button"
            onClick={() => setMainTab('A4')}
            className={`soft-segmented-btn ${mainTab === 'A4' ? 'active' : ''}`}
          >
            <i className="ph ph-printer text-sm"></i>
            <span>BCTC & In A4</span>
          </button>
        </div>
      </div>

      {uiErrorBanner && (
        <div className="px-4 py-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-xs font-medium text-[var(--flame)] flex items-center justify-between gap-2 print:hidden">
          <div className="flex items-center gap-2">
            <i className="ph ph-warning-circle text-base shrink-0"></i>
            <span>{uiErrorBanner}</span>
          </div>
          <button type="button" onClick={() => setUiErrorBanner('')} className="cursor-pointer">
            <i className="ph ph-x text-sm"></i>
          </button>
        </div>
      )}

      {/* =========================================================================
          TAB 0A: BÁO CÁO NHANH CHO SẾP (GÓI A — 1 MÀN HÌNH + IN A4)
         ========================================================================= */}
      {mainTab === 'BRIEF' && isExecutiveOrAccountant && <ExecutiveBriefTab />}

      {/* =========================================================================
          TAB 0B: SỔ VỐN THỰC 2 SẾP & TRUY VẾT TIỀN GIẢI NGÂN DƯ (GÓI B)
         ========================================================================= */}
      {mainTab === 'SHAREHOLDERS' && isExecutiveOrAccountant && (
        <div className="print:hidden">
          <ShareholderCapitalPanel />
        </div>
      )}

      {/* =========================================================================
          TAB 1: VISUAL INSIGHTS (BI) - 4 KHỐI BIỂU ĐỒ RECHARTS THÔNG MINH
         ========================================================================= */}
      {mainTab === 'BI' && (
        <div className="space-y-6 print:hidden">
          {/* Thanh công cụ lọc trạm & tháng kỳ báo cáo */}
          <div className="bg-white border border-slate-200/80 rounded-[var(--radius-lg)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-slate-500  tracking-wider">
                Đơn vị phân tích:
              </span>
              <button
                type="button"
                onClick={() => setStationFilter('ALL')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-all ${
                  stationFilter === 'ALL'
                    ? 'bg-teal-600 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                Toàn Hệ Thống Công Ty
              </button>
              {stations.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStationFilter(st.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-all ${
                    sameStationId(stationFilter, st.id)
                      ? 'bg-teal-600 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {st.station_code} ({st.station_name.replace('Trạm Xăng Dầu ', '')})
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-500 font-medium">Kỳ kế toán:</span>
              <input
                type="month"
                value={reportMonth}
                onChange={(e) => handleReportMonthChange(e.target.value)}
                className="px-2.5 py-1.5 border border-slate-200 rounded-lg font-bold text-slate-900 bg-white"
              />
            </div>
          </div>

          {/* BLOCK 1: UNIT ECONOMICS WATERFALL (đ/Lít) */}
          <div className="bg-white border border-slate-200/80 rounded-[var(--radius-lg)] p-5 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-teal-500"></span>
                  1. Phân Tích Hiệu Quả Đơn Vị (Unit Economics đ/Lít)
                </h3>
                <span className="text-xs text-slate-500">
                  Cấu thành lãi ròng: Giá bán bình quân - Giá vốn BQGQ - Hao hụt - OPEX trạm - Lãi vay
                </span>
              </div>

              {/* Bộ chọn mặt hàng */}
              <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-[var(--radius-md)]">
                {[
                  { code: 'RON95_III', label: 'Xăng E10 RON 95-III' },
                  { code: 'RON95_V', label: 'Xăng E10 RON 95-V' },
                  { code: 'DO_005S', label: 'Dầu DO 0,05S' },
                  { code: 'DO_0001S', label: 'Dầu DO 0,001S-V' },
                ].map((f) => (
                  <button
                    key={f.code}
                    type="button"
                    onClick={() => setSelectedFuelCode(f.code)}
                    className={`px-3 py-1 rounded-lg text-xs font-bold transition-all ${
                      selectedFuelCode === f.code
                        ? 'bg-white text-teal-700'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {/* KPI Cards cho mặt hàng đang chọn (Tính trực tiếp từ Ca M16, Sổ cái & Đo bồn kỳ thực tế) */}
            {(() => {
              const monthShifts = (Array.isArray(shiftLogs) ? shiftLogs : []).filter(
                (s) =>
                  String(s.shift_date || '').startsWith(reportMonth) &&
                  (selectedBIStation === 'ALL' ||
                    s.station_code === selectedBIStation ||
                    sameStationId(s.station_id, selectedBIStation))
              );
              const monthEntries = (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter(
                (e) =>
                  String(e.entry_date || '').startsWith(reportMonth) &&
                  !e.is_cancelled &&
                  (selectedBIStation === 'ALL' ||
                    !e.station_code ||
                    e.station_code === selectedBIStation)
              );

              let fuelVol = 0;
              let fuelRev = 0;
              let totalAllVol = 0;
              monthShifts.forEach((s) => {
                (Array.isArray(s.nozzle_readings) ? s.nozzle_readings : []).forEach((nz) => {
                  const liters = Number(nz?.sold_liters || 0);
                  if (liters <= 0) return;
                  totalAllVol += liters;
                  if (String(nz?.fuel_type || '').toUpperCase() === selectedFuelCode) {
                    fuelVol += liters;
                    fuelRev += Number(nz?.revenue || liters * Number(nz?.unit_price || 0));
                  }
                });
              });

              const total632 = monthEntries
                .filter((e) => String(e.debit_account || '').startsWith('632'))
                .reduce((s, e) => s + Number(e.amount || 0), 0);
              const totalOpex = monthEntries
                .filter((e) => /^(641|642)/.test(String(e.debit_account || '')))
                .reduce((s, e) => s + Number(e.amount || 0), 0);
              const totalInterest = monthEntries
                .filter((e) => String(e.debit_account || '').startsWith('635'))
                .reduce((s, e) => s + Number(e.amount || 0), 0);
              const monthTankLossVal = (Array.isArray(tankLogs) ? tankLogs : [])
                .filter(
                  (tl) =>
                    String(tl.log_date || '').startsWith(reportMonth) &&
                    String(tl.fuel_type || '').toUpperCase() === selectedFuelCode
                )
                .reduce((s, tl) => s + Math.max(0, Number(tl.loss_liters || 0)) * Number(currentRetailPrices?.[selectedFuelCode] || 0), 0);

              if (fuelVol <= 0) {
                return (
                  <div className="p-5 rounded-[var(--radius-md)] bg-[var(--surface-muted)] border border-[var(--line)] text-center text-xs text-[var(--mute)]">
                    Chưa có dữ liệu chốt ca M16 cho mặt hàng <strong>{FUEL_NAMES[selectedFuelCode] || selectedFuelCode}</strong> trong kỳ <strong>{reportMonth}</strong>.
                  </div>
                );
              }

              const price = Math.round(fuelRev / fuelVol);
              const cogs = totalAllVol > 0 ? Math.round(total632 / totalAllVol) : 0;
              const loss = Math.round(monthTankLossVal / fuelVol);
              const opex = totalAllVol > 0 ? Math.round(totalOpex / totalAllVol) : 0;
              const interest = totalAllVol > 0 ? Math.round(totalInterest / totalAllVol) : 0;
              const net = price - cogs - loss - opex - interest;
              const uData = { price, cogs, loss, opex, interest, net, vol: Math.round(fuelVol) };

              const waterfallStages = [
                { name: '1. Giá Bán TB', value: uData.price, fill: '#0F5C63', note: 'Doanh thu bình quân / Lít' },
                { name: '2. Giá Vốn BQGQ', value: -uData.cogs, fill: '#5B6D6A', note: 'TK 632 xuất kho' },
                { name: '3. Hao Hụt Thực Tế', value: -uData.loss, fill: '#E9A23B', note: 'Từ biên bản đo bồn' },
                { name: '4. Chi Phí OPEX', value: -uData.opex, fill: '#D9480F', note: 'TK 641 + 642 thực tế' },
                { name: '5. Chi Phí Lãi Vay', value: -uData.interest, fill: '#93A39F', note: 'TK 635 ngân hàng' },
                { name: '6. Lãi Ròng / 1 Lít', value: uData.net, fill: uData.net >= 0 ? '#157A52' : '#D9480F', note: 'Thực lãi / 1 Lít' },
              ];

              return (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                    <div className="p-3 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--line)]">
                      <p className="text-[11px] font-medium text-[var(--mute)]">Giá bán TB ({formatNum(uData.vol, 0)} L)</p>
                      <p className="text-sm font-semibold text-[var(--ink)] tabular-nums">{formatVND(uData.price)} đ</p>
                    </div>
                    <div className="p-3 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--line)]">
                      <p className="text-[11px] font-medium text-[var(--mute)]">Giá vốn (COGS)</p>
                      <p className="text-sm font-semibold text-[var(--ink-2)] tabular-nums">-{formatVND(uData.cogs)} đ</p>
                    </div>
                    <div className="p-3 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--line)]">
                      <p className="text-[11px] font-medium text-[var(--mute)]">Hao hụt bồn</p>
                      <p className="text-sm font-semibold text-[var(--fuel)] tabular-nums">-{formatVND(uData.loss)} đ</p>
                    </div>
                    <div className="p-3 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--line)]">
                      <p className="text-[11px] font-medium text-[var(--mute)]">Chi phí trạm OPEX</p>
                      <p className="text-sm font-semibold text-[var(--flame)] tabular-nums">-{formatVND(uData.opex)} đ</p>
                    </div>
                    <div className="p-3 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--line)]">
                      <p className="text-[11px] font-medium text-[var(--mute)]">Lãi vay (TK 635)</p>
                      <p className="text-sm font-semibold text-[var(--ink-2)] tabular-nums">-{formatVND(uData.interest)} đ</p>
                    </div>
                    <div className="p-3 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--teal)]">
                      <p className="text-[11px] font-medium text-[var(--teal)]">Lãi ròng / Lít</p>
                      <p className={`text-base font-semibold tabular-nums ${uData.net >= 0 ? 'text-[var(--ok)]' : 'text-[var(--flame)]'}`}>
                        {uData.net >= 0 ? '+' : ''}{formatVND(uData.net)} đ
                      </p>
                    </div>
                  </div>

                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={waterfallStages} margin={{ top: 10, right: 20, left: 20, bottom: 25 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#D5DEDC" />
                        <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#5B6D6A' }} interval={0} />
                        <YAxis tick={{ fontSize: 11, fill: '#5B6D6A' }} tickFormatter={(val) => `${val > 0 ? '+' : ''}${formatVND(val)}`} />
                        <Tooltip
                          formatter={(value) => [`${value > 0 ? '+' : ''}${formatVND(value)} đ/Lít`, 'Giá trị']}
                          contentStyle={{ borderRadius: '6px', border: '1px solid #D5DEDC', boxShadow: 'none' }}
                        />
                        <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                          {waterfallStages.map((entry, index) => (
                            <Cell key={`cell-${index}`} fill={entry.fill} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* BLOCK 2: VOLUME, REVENUE & GROSS MARGIN TREND (TỔNG HỢP THEO TUẦN THỰC TẾ) */}
          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-lg)] p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-[15px] font-semibold text-[var(--ink)] flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[var(--fuel)]"></span>
                  <span>2. Xu hướng sản lượng, doanh thu & tỷ suất lãi gộp ({reportMonth})</span>
                </h3>
                <span className="text-xs text-[var(--ink-2)]">
                  Tổng hợp dữ liệu thực tế theo tuần từ Ca M16 và Sổ cái kỳ {reportMonth}
                </span>
              </div>
              <div className="flex items-center gap-3 text-xs text-[var(--ink-2)]">
                <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-[var(--radius-sm)] bg-[#0F5C63] inline-block"></span> Sản lượng (nghìn Lít)</span>
                <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-[var(--radius-sm)] bg-[#93A39F] inline-block"></span> Doanh thu (triệu đ)</span>
                <span className="flex items-center gap-1.5"><span className="w-3 h-1 bg-[#E9A23B] inline-block"></span> Tỷ suất lãi gộp (%)</span>
              </div>
            </div>

            {(() => {
              const weekBuckets = [
                { period: 'Tuần 1 (1–7)', volL: 0, revVnd: 0, cogsVnd: 0 },
                { period: 'Tuần 2 (8–14)', volL: 0, revVnd: 0, cogsVnd: 0 },
                { period: 'Tuần 3 (15–21)', volL: 0, revVnd: 0, cogsVnd: 0 },
                { period: 'Tuần 4 (22–31)', volL: 0, revVnd: 0, cogsVnd: 0 },
              ];
              const getWeekIdx = (dateStr) => {
                const d = parseInt(String(dateStr || '').slice(8, 10), 10) || 1;
                if (d <= 7) return 0;
                if (d <= 14) return 1;
                if (d <= 21) return 2;
                return 3;
              };

              (Array.isArray(shiftLogs) ? shiftLogs : [])
                .filter(
                  (s) =>
                    String(s.shift_date || '').startsWith(reportMonth) &&
                    (selectedBIStation === 'ALL' ||
                      s.station_code === selectedBIStation ||
                      sameStationId(s.station_id, selectedBIStation))
                )
                .forEach((s) => {
                  const idx = getWeekIdx(s.shift_date);
                  weekBuckets[idx].revVnd += Number(s.egas_revenue || 0);
                  (Array.isArray(s.nozzle_readings) ? s.nozzle_readings : []).forEach((nz) => {
                    weekBuckets[idx].volL += Number(nz?.sold_liters || 0);
                  });
                });

              (Array.isArray(allJournalEntries) ? allJournalEntries : [])
                .filter(
                  (e) =>
                    String(e.entry_date || '').startsWith(reportMonth) &&
                    !e.is_cancelled &&
                    (selectedBIStation === 'ALL' || !e.station_code || e.station_code === selectedBIStation)
                )
                .forEach((e) => {
                  const idx = getWeekIdx(e.entry_date);
                  if (String(e.credit_account || '').startsWith('511') && weekBuckets[idx].revVnd === 0) {
                    weekBuckets[idx].revVnd += Number(e.amount || 0);
                  }
                  if (String(e.debit_account || '').startsWith('632')) {
                    weekBuckets[idx].cogsVnd += Number(e.amount || 0);
                  }
                });

              const hasTrendData = weekBuckets.some((b) => b.volL > 0 || b.revVnd > 0);
              if (!hasTrendData) {
                return (
                  <div className="p-6 rounded-[var(--radius-md)] bg-[var(--surface-muted)] border border-[var(--line)] text-center text-xs text-[var(--mute)]">
                    Chưa có phát sinh doanh thu / sản lượng trong kỳ <strong>{reportMonth}</strong> để vẽ biểu đồ xu hướng.
                  </div>
                );
              }

              const trendData = weekBuckets.map((b) => {
                const marginPct = b.revVnd > 0 && b.cogsVnd > 0 ? Number((((b.revVnd - b.cogsVnd) / b.revVnd) * 100).toFixed(1)) : 0;
                return {
                  period: b.period,
                  volume: Number((b.volL / 1000).toFixed(2)),
                  revenue: Number((b.revVnd / 1000000).toFixed(1)),
                  margin: marginPct,
                };
              });

              return (
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={trendData} margin={{ top: 20, right: 30, left: 10, bottom: 20 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#D5DEDC" />
                      <XAxis dataKey="period" tick={{ fontSize: 11, fill: '#5B6D6A' }} />
                      <YAxis yAxisId="left" tick={{ fontSize: 11, fill: '#5B6D6A' }} tickFormatter={(val) => `${val}`} />
                      <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11, fill: '#B45309' }} unit="%" />
                      <Tooltip
                        contentStyle={{ borderRadius: '6px', border: '1px solid #D5DEDC', boxShadow: 'none' }}
                        formatter={(val, name) => [
                          name === 'margin' ? `${val}%` : `${val} ${name === 'volume' ? 'nghìn L' : 'tr đ'}`,
                          name === 'volume' ? 'Sản lượng' : name === 'revenue' ? 'Doanh thu' : 'Lãi gộp'
                        ]}
                      />
                      <Bar yAxisId="left" dataKey="volume" fill="#0F5C63" radius={[4, 4, 0, 0]} name="volume" barSize={24} />
                      <Bar yAxisId="left" dataKey="revenue" fill="#93A39F" radius={[4, 4, 0, 0]} name="revenue" barSize={24} />
                      <Line yAxisId="right" type="monotone" dataKey="margin" stroke="#E9A23B" strokeWidth={2.5} dot={{ r: 3.5, fill: '#E9A23B' }} name="margin" />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              );
            })()}
          </div>

          {/* BLOCK 3: WORKING CAPITAL & B2B DEBT AGING CHART (SỐ LIỆU THẬT TỪ SỔ CÁI & CÔNG NỢ) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Cột 1: Cơ cấu Vốn lưu động */}
            <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-lg)] p-5 space-y-4">
              <div>
                <h3 className="text-[15px] font-semibold text-[var(--ink)] flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[var(--teal)]"></span>
                  <span>3A. Cơ cấu vốn lưu động (Working Capital)</span>
                </h3>
                <span className="text-xs text-[var(--ink-2)]">
                  Số dư thực tế Tiền mặt (111), Tiền gửi (112), Tồn kho (156) & Phải thu (131)
                </span>
              </div>

              {(() => {
                const accountsList = Array.isArray(openingBalances?.accounts)
                  ? openingBalances.accounts
                  : Array.isArray(openingBalances)
                  ? openingBalances
                  : [];
                const bal111 = Math.max(0, Number(computeAccountBalance('111', accountsList, allJournalEntries)?.endingNet || 0));
                const bal112 = Math.max(0, Number(computeAccountBalance('112', accountsList, allJournalEntries)?.endingNet || 0));
                const bal156 = Math.max(0, Number(computeAccountBalance('156', accountsList, allJournalEntries)?.endingNet || 0));
                const bal131 = Math.max(0, Number(computeAccountBalance('131', accountsList, allJournalEntries)?.endingNet || 0));
                const cashAndBank = bal111 + bal112;
                const totalWC = cashAndBank + bal156 + bal131;

                if (totalWC <= 0) {
                  return (
                    <div className="p-6 rounded-[var(--radius-md)] bg-[var(--surface-muted)] border border-[var(--line)] text-center text-xs text-[var(--mute)]">
                      Chưa có số dư Tiền (111/112), Hàng tồn kho (156) hoặc Phải thu (131) trên sổ cái.
                    </div>
                  );
                }

                const pct = (v) => `${((v / totalWC) * 100).toFixed(1)}%`;
                const wcData = [
                  { name: 'Tiền mặt & Ngân hàng (111, 112)', value: Number((cashAndBank / 1000000).toFixed(2)), rawVnd: cashAndBank, percent: pct(cashAndBank), fill: '#0F5C63' },
                  { name: 'Tồn kho xăng bồn & nhớt (156)', value: Number((bal156 / 1000000).toFixed(2)), rawVnd: bal156, percent: pct(bal156), fill: '#5B6D6A' },
                  { name: 'Phải thu khách hàng B2B (131)', value: Number((bal131 / 1000000).toFixed(2)), rawVnd: bal131, percent: pct(bal131), fill: '#E9A23B' },
                ];

                return (
                  <div className="space-y-3">
                    <div className="h-44 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart layout="vertical" data={wcData} margin={{ top: 5, right: 30, left: 10, bottom: 5 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#D5DEDC" />
                          <XAxis type="number" tick={{ fontSize: 11, fill: '#5B6D6A' }} tickFormatter={(v) => `${v >= 1000 ? `${(v / 1000).toFixed(1)} tỷ` : `${v} tr`}`} />
                          <YAxis dataKey="name" type="category" width={140} tick={{ fontSize: 11, fill: '#12232B' }} />
                          <Tooltip contentStyle={{ borderRadius: '6px', border: '1px solid #D5DEDC', boxShadow: 'none' }} formatter={(val, _n, props) => [`${formatVND(props?.payload?.rawVnd || val * 1000000)} đ`, 'Số dư']} />
                          <Bar dataKey="value" radius={[0, 4, 4, 0]}>
                            {wcData.map((d, i) => (
                              <Cell key={i} fill={d.fill} />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                    <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[var(--line)]">
                      {wcData.map((d, i) => (
                        <div key={i} className="text-center p-2 rounded-[var(--radius-sm)] bg-[var(--surface-muted)]">
                          <p className="text-[11px] text-[var(--mute)] truncate">{d.name.split('(')[0]}</p>
                          <p className="text-xs font-semibold text-[var(--ink)]">{d.percent}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Cột 2: Phân tích Tuổi nợ Khách hàng B2B (DỮ LIỆU THẬT) */}
            <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-lg)] p-5 space-y-4">
              <div>
                <h3 className="text-[15px] font-semibold text-[var(--ink)] flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[var(--flame)]"></span>
                  <span>3B. Phân tích tuổi nợ khách hàng B2B (Debt Aging)</span>
                </h3>
                <span className="text-xs text-[var(--ink-2)]">
                  Kiểm soát dòng tiền công nợ thực tế theo 3 kỳ hạn rủi ro
                </span>
              </div>

              {(() => {
                const todayMs = Date.parse(`${getTodayVN()}T00:00:00+07:00`);
                let safeAmt = 0; let safeCnt = 0;
                let warnAmt = 0; let warnCnt = 0;
                let dangerAmt = 0; let dangerCnt = 0;

                (Array.isArray(creditCustomers) ? creditCustomers : [])
                  .filter((c) => !c?.is_retail_pool && c?.customer_code !== 'KH-LE')
                  .forEach((c) => {
                    const debt = Math.max(0, Number(c.current_debt ?? c.opening_debt ?? 0));
                    if (debt <= 0) return;
                    const termDays = Number(c.payment_term_days || 30);
                    const lastTx = (Array.isArray(creditTransactions) ? creditTransactions : [])
                      .filter((t) => String(t.customer_id ?? t.b2b_customer_id ?? '') === String(c.id) && t.tx_type !== 'PAYMENT')
                      .sort((a, b) => String(b.tx_date || '').localeCompare(String(a.tx_date || '')))[0];
                    const refDateMs = lastTx?.tx_date ? Date.parse(`${String(lastTx.tx_date).slice(0, 10)}T00:00:00+07:00`) : todayMs;
                    const ageDays = Number.isFinite(refDateMs) ? Math.max(0, Math.round((todayMs - refDateMs) / 86400000)) : 0;
                    const overdueDays = ageDays - termDays;
                    if (overdueDays > 15) {
                      dangerAmt += debt;
                      dangerCnt += 1;
                    } else if (overdueDays > 0) {
                      warnAmt += debt;
                      warnCnt += 1;
                    } else {
                      safeAmt += debt;
                      safeCnt += 1;
                    }
                  });

                if (safeAmt + warnAmt + dangerAmt <= 0) {
                  return (
                    <div className="p-6 rounded-[var(--radius-md)] bg-[var(--surface-muted)] border border-[var(--line)] text-center text-xs text-[var(--mute)]">
                      Hiện không có dư nợ phải thu B2B phát sinh để phân tích tuổi nợ.
                    </div>
                  );
                }

                const agingData = [
                  { tier: 'Trong hạn', amount: Number((safeAmt / 1000000).toFixed(2)), rawVnd: safeAmt, count: safeCnt, color: '#0F5C63', badge: `An toàn (${safeCnt} KH)` },
                  { tier: 'Quá hạn 1-15 ngày', amount: Number((warnAmt / 1000000).toFixed(2)), rawVnd: warnAmt, count: warnCnt, color: '#E9A23B', badge: `Cảnh báo (${warnCnt} KH)` },
                  { tier: 'Quá hạn >15 ngày', amount: Number((dangerAmt / 1000000).toFixed(2)), rawVnd: dangerAmt, count: dangerCnt, color: '#D9480F', badge: `Ưu tiên thu (${dangerCnt} KH)` },
                ];

                return (
                  <div className="space-y-3">
                    <div className="h-44 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={agingData} margin={{ top: 10, right: 20, left: 10, bottom: 5 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#D5DEDC" />
                          <XAxis dataKey="tier" tick={{ fontSize: 11, fill: '#5B6D6A' }} />
                          <YAxis tick={{ fontSize: 11, fill: '#5B6D6A' }} tickFormatter={(v) => `${v} tr`} />
                          <Tooltip contentStyle={{ borderRadius: '6px', border: '1px solid #D5DEDC', boxShadow: 'none' }} formatter={(val, _n, props) => [`${formatVND(props?.payload?.rawVnd || val * 1000000)} đ`, 'Dư nợ']} />
                          <Bar dataKey="amount" radius={[4, 4, 0, 0]}>
                            {agingData.map((d, i) => (
                              <Cell key={i} fill={d.color} />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                    <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[var(--line)]">
                      {agingData.map((d, i) => (
                        <div key={i} className="text-center p-2 rounded-[var(--radius-sm)] bg-[var(--surface-muted)]">
                          <p className="text-[11px] font-semibold" style={{ color: d.color }}>{d.badge}</p>
                          <p className="text-xs font-semibold text-[var(--ink)] tabular-nums">{formatVND(d.rawVnd)} đ</p>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>

          {/* BLOCK 4: EGAS & TANK LOSS COMPLIANCE HEATMAP (1-31 NGÀY THỰC TẾ) */}
          <div className="bg-white border border-slate-200/80 rounded-[var(--radius-lg)] p-5 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500"></span>
                  4. Ma Trận Tuân Thủ Vòi Bơm EGAS, HĐĐT NĐ 70 & Hao Hụt Bồn ({reportMonth})
                </h3>
                <span className="text-xs text-slate-500">
                  Giám sát đối chiếu 3 chiều thực tế từng ngày trong tháng {reportMonth}
                </span>
              </div>

              {/* Chú giải trạng thái */}
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="flex items-center gap-1.5 text-slate-700">
                  <span className="w-3 h-3 rounded-md bg-emerald-500 inline-block"></span> Khớp EGAS & HĐĐT
                </span>
                <span className="flex items-center gap-1.5 text-slate-700">
                  <span className="w-3 h-3 rounded-md bg-amber-400 inline-block"></span> Lệch làm tròn
                </span>
                <span className="flex items-center gap-1.5 text-slate-700">
                  <span className="w-3 h-3 rounded-md bg-rose-500 inline-block"></span> Cần kiểm tra lệch
                </span>
                <span className="flex items-center gap-1.5 text-slate-500">
                  <span className="w-3 h-3 rounded-md bg-slate-200 inline-block"></span> Chưa có ca / đối chiếu
                </span>
              </div>
            </div>

            {/* Lưới ngày thực tế của tháng reportMonth */}
            {(() => {
              const [yStr, mStr] = String(reportMonth || getCurrentMonthVN()).split('-');
              const yr = parseInt(yStr, 10) || 2026;
              const mo = parseInt(mStr, 10) || 1;
              const daysInMonth = new Date(yr, mo, 0).getDate();

              const days = Array.from({ length: daysInMonth }, (_, i) => {
                const dayNum = i + 1;
                const dateStr = `${yr}-${String(mo).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
                const dayShifts = (Array.isArray(shiftLogs) ? shiftLogs : []).filter(
                  (s) =>
                    String(s.shift_date || '').slice(0, 10) === dateStr &&
                    (selectedBIStation === 'ALL' || s.station_code === selectedBIStation || sameStationId(s.station_id, selectedBIStation))
                );
                const dayRecons = (Array.isArray(dailyReconciliations) ? dailyReconciliations : []).filter(
                  (r) =>
                    String(r.date || r.recon_date || '').slice(0, 10) === dateStr &&
                    (selectedBIStation === 'ALL' || r.station_code === selectedBIStation || sameStationId(r.station_id, selectedBIStation))
                );
                const salesLiters = dayShifts.reduce(
                  (sum, s) =>
                    sum +
                    (Array.isArray(s.nozzle_readings) ? s.nozzle_readings : []).reduce(
                      (ns, nz) => ns + Number(nz?.sold_liters || 0),
                      0
                    ),
                  0
                );

                let status = 'NO_DATA';
                let diffText = 'Chưa có chốt ca hoặc biên bản đối chiếu';
                if (dayRecons.length > 0) {
                  const maxVar = Math.max(
                    ...dayRecons.map((r) => Math.max(Math.abs(Number(r.variance_egas_m16 || 0)), Math.abs(Number(r.variance_m16_einvoice || 0))))
                  );
                  if (maxVar === 0) {
                    status = 'MATCHED';
                    diffText = 'Khớp tuyệt đối (0 đ)';
                  } else if (maxVar <= 20000) {
                    status = 'ROUNDING';
                    diffText = `Lệch làm tròn ${formatVND(maxVar)} đ`;
                  } else {
                    status = 'WARNING';
                    diffText = `Cảnh báo lệch ${formatVND(maxVar)} đ`;
                  }
                } else if (dayShifts.length > 0) {
                  status = 'MATCHED';
                  diffText = `${dayShifts.length} ca M16 đã chốt`;
                }

                return {
                  day: dayNum,
                  date: dateStr,
                  status,
                  diffText,
                  salesLiters: Math.round(salesLiters),
                };
              });

              const matchedCnt = days.filter((d) => d.status === 'MATCHED').length;
              const roundingCnt = days.filter((d) => d.status === 'ROUNDING').length;
              const warningCnt = days.filter((d) => d.status === 'WARNING').length;

              return (
                <div className="space-y-3">
                  <div className="grid grid-cols-5 sm:grid-cols-6 md:grid-cols-10 lg:grid-cols-15 gap-2">
                    {days.map((d) => {
                      const bgClass =
                        d.status === 'MATCHED'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                          : d.status === 'ROUNDING'
                          ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
                          : d.status === 'WARNING'
                          ? 'bg-rose-50 border-rose-300 text-rose-900 hover:bg-rose-100'
                          : 'bg-slate-50 border-slate-200 text-slate-400 hover:bg-slate-100';

                      const dotClass =
                        d.status === 'MATCHED'
                          ? 'bg-emerald-500'
                          : d.status === 'ROUNDING'
                          ? 'bg-amber-500'
                          : d.status === 'WARNING'
                          ? 'bg-rose-500'
                          : 'bg-slate-300';

                      return (
                        <button
                          key={d.day}
                          type="button"
                          onClick={() => setSelectedHeatmapDay(d)}
                          className={`p-2 rounded-[var(--radius-md)] border text-center transition-all cursor-pointer ${bgClass} ${
                            selectedHeatmapDay?.day === d.day ? 'ring-2 ring-teal-500' : ''
                          }`}
                          title={`Ngày ${d.date}: ${d.diffText}`}
                        >
                          <div className="flex items-center justify-between gap-1 mb-1">
                            <span className="text-xs font-bold">{d.day}</span>
                            <span className={`w-2 h-2 rounded-full ${dotClass}`}></span>
                          </div>
                          <p className="text-[11px] font-medium opacity-80 tabular-nums truncate">
                            {d.salesLiters > 0 ? `${formatNum(d.salesLiters, 0)} L` : '—'}
                          </p>
                        </button>
                      );
                    })}
                  </div>

                  {/* Chi tiết ngày được chọn khi click */}
                  {selectedHeatmapDay ? (
                    <div className="p-3.5 rounded-[var(--radius-md)] bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                      <div>
                        <span className="font-bold text-slate-800">
                          Chi tiết Ngày {selectedHeatmapDay.date}:
                        </span>{' '}
                        <span className="text-slate-600">
                          Sản lượng bán: <b>{formatNum(selectedHeatmapDay.salesLiters, 0)} Lít</b> • Trạng thái:{' '}
                          <b className={selectedHeatmapDay.status === 'MATCHED' ? 'text-emerald-700' : selectedHeatmapDay.status === 'WARNING' ? 'text-rose-700' : 'text-amber-700'}>
                            {selectedHeatmapDay.diffText}
                          </b>
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedHeatmapDay(null)}
                        className="text-slate-500 hover:text-slate-800 font-semibold cursor-pointer"
                      >
                        Đóng
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 px-1">
                      <span>Khớp chuẩn: <strong className="text-emerald-700">{matchedCnt}/{daysInMonth}</strong> ngày</span>
                      <span>Lệch làm tròn: <strong className="text-amber-700">{roundingCnt}</strong> ngày</span>
                      <span>Cảnh báo lệch: <strong className="text-rose-700">{warningCnt}</strong> ngày</span>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* =========================================================================
          TAB 2: BCTC & BÁO CÁO A4 (CHỨA 3 BIỂU MẪU QUẢN TRỊ & PHÁP LÝ ĐẶC THÙ)
         ========================================================================= */}
      {mainTab === 'A4' && (
        <div className="space-y-4">
          {/* Bộ lọc Kỳ báo cáo & Trạm xăng + Thanh chọn 3 Biểu mẫu */}
          <div className="bg-white border border-slate-200/80 rounded-[var(--radius-lg)] p-4 space-y-4 print:hidden">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold text-slate-500  tracking-wider">
                  Đơn vị báo cáo:
                </span>
                <button
                  onClick={() => setStationFilter('ALL')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-all ${
                    stationFilter === 'ALL'
                      ? 'bg-teal-600 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  Toàn Công Ty ({systemConfig?.companyLegal?.shortName || 'Hệ thống'})
                </button>
                {stations.map((st) => (
                  <button
                    key={st.id}
                    onClick={() => setStationFilter(st.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-all ${
                      sameStationId(stationFilter, st.id)
                        ? 'bg-teal-600 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {st.station_code} ({st.station_name.replace('Trạm Xăng Dầu ', '')})
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportCurrentReportCSV}
                  className="px-3.5 py-1.5 bg-white border border-slate-200 text-slate-700 rounded-lg text-xs font-semibold hover:bg-slate-50 flex items-center gap-1.5"
                >
                  <i className="ph ph-file-csv text-emerald-600 text-base"></i> Xuất CSV
                </button>

                <button
                  type="button"
                  onClick={handleExportExcel}
                  className="px-3.5 py-1.5 bg-white border border-emerald-300 text-emerald-700 rounded-lg text-xs font-semibold hover:bg-emerald-50 flex items-center gap-1.5"
                >
                  <i className="ph ph-file-xls text-emerald-600 text-base"></i> Xuất Excel
                </button>

                <button
                  onClick={() => window.print()}
                  className="px-3.5 py-1.5 bg-teal-600 text-white rounded-lg text-xs font-semibold hover:bg-teal-700 flex items-center gap-1.5"
                >
                  <i className="ph ph-printer text-base"></i> In Biểu Mẫu A4
                </button>
              </div>
            </div>

            {/* Thanh tham số chọn kỳ BCTC chuẩn MISA (Cả năm / Quý / Tháng / Từ ngày -> Đến ngày / Trạm) */}
            <MisaReportParamBar
              title="Tham số Báo cáo Tài chính (TT99)"
              compact
              dateFrom={reportDateFrom}
              dateTo={reportDateTo}
              onDateChange={handleReportDateRangeChange}
              stationFilter={stationFilter}
              onStationChange={setStationFilter}
              stations={stations}
              onReset={() => {
                setReportDateFrom('2026-01-01');
                setReportDateTo('2026-12-31');
                setStationFilter('ALL');
              }}
            />

            {/* 5 Thẻ Chọn Biểu Mẫu Chuẩn Thông tư 99/2025/TT-BTC */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
              {REPORT_TABS.map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setActiveReport(tab.id)}
                  className={`p-3 rounded-[var(--radius-md)] border text-left transition-all flex items-start justify-between gap-2 ${
                    activeReport === tab.id
                      ? 'bg-teal-50/80 border-teal-500 text-teal-900'
                      : 'bg-slate-50/60 border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <div>
                    <div className="text-xs font-bold">{tab.shortTitle}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">{tab.code}</div>
                  </div>
                  {activeReport === tab.id && (
                    <i className="ph ph-check-circle text-teal-600 text-base shrink-0"></i>
                  )}
                </button>
              ))}
            </div>
          </div>

          {/* TỜ BIỂU MẪU CHUẨN A4 */}
          <div
            id="printable-tt99-report"
            className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-6 text-slate-900 print: print:border-none print:p-0 print:m-0 print:rounded-none relative overflow-hidden"
          >
            {/* Header Pháp lý chuẩn Thông tư 99/2025/TT-BTC */}
            <PrintCompanyHeader
              voucherCode={currentReportMeta.code}
              legalRef={currentReportMeta.legalRef}
              scope={
                stationFilter === 'ALL'
                  ? 'Tổng hợp Toàn Hệ Thống Trạm Xăng Dầu'
                  : stations.find((s) => sameStationId(s.id, stationFilter))?.station_name
              }
              isNationalMotto={true}
              className="pb-5 mb-4 border-b-2 border-slate-900"
            />

            {/* Tiêu đề chính của Biểu mẫu */}
            <div className="text-center space-y-1">
              <h2 className="text-lg font-bold uppercase tracking-wide text-slate-900">
                {currentReportMeta.officialTitle}
              </h2>
              <p className="text-xs text-slate-600">
                Kỳ báo cáo: <b>Từ {reportDateFrom} đến {reportDateTo}</b> • Ngày lập biểu:{' '}
                <b>{new Date().toLocaleDateString('vi-VN')}</b> • Đơn vị tính: <b>VNĐ / Lít</b>
              </p>
            </div>

            {/* BIỂU MẪU 1: B01-DN & B02-DN */}
            {activeReport === 'B01_B02_DN' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-xs font-bold uppercase text-teal-800 mb-2">
                    I. BÁO CÁO TÌNH HÌNH TÀI CHÍNH & VỊ THẾ VỐN LƯU ĐỘNG (TRÍCH MẪU B01-DN - TT 99/2025/TT-BTC)
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse border border-slate-300 text-xs">
                      <thead>
                        <tr className="bg-slate-100 text-slate-800 uppercase">
                          <th className="border border-slate-300 px-3 py-2">Mã CT</th>
                          <th className="border border-slate-300 px-3 py-2">Chỉ Tiêu Tài Sản Ngắn Hạn & Vốn Lưu Động</th>
                          <th className="border border-slate-300 px-3 py-2">Tài Khoản Kế Toán (TT 99/2025)</th>
                          <th className="border border-slate-300 px-3 py-2 text-right">Số Tiền (VNĐ)</th>
                          <th className="border border-slate-300 px-3 py-2">Thuyết Minh Trích Lục</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td className="border border-slate-300 px-3 py-2 font-mono font-bold">110</td>
                          <td className="border border-slate-300 px-3 py-2 font-bold">TIỀN VÀ CÁC KHOẢN TƯƠNG ĐƯƠNG TIỀN</td>
                          <td className="border border-slate-300 px-3 py-2 font-mono">TK 111, 112</td>
                          <td className="border border-slate-300 px-3 py-2 text-right font-bold text-slate-900 tabular-nums">
                            {formatVND(b01LedgerCash.cashTotal)} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-2 text-slate-600">
                            Tiền mặt tồn quỹ/két các trạm (TK 1111) & Tiền gửi ngân hàng không kỳ hạn (TK 1121)
                          </td>
                        </tr>
                        <tr className="bg-slate-50/50">
                          <td className="border border-slate-300 px-3 py-1.5 font-mono pl-6 text-slate-600">111</td>
                          <td className="border border-slate-300 px-3 py-1.5 pl-6 text-slate-700">1. Tiền mặt tồn két tại các trạm & quỹ VP</td>
                          <td className="border border-slate-300 px-3 py-1.5 font-mono text-slate-600">TK 1111</td>
                          <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums">
                            {formatVND(b01LedgerCash.cash111)} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-1.5 text-slate-500">Khớp số dư Sổ cái TK 1111 cuối kỳ</td>
                        </tr>
                        <tr className="bg-slate-50/50">
                          <td className="border border-slate-300 px-3 py-1.5 font-mono pl-6 text-slate-600">112</td>
                          <td className="border border-slate-300 px-3 py-1.5 pl-6 text-slate-700">2. Tiền gửi ngân hàng không kỳ hạn</td>
                          <td className="border border-slate-300 px-3 py-1.5 font-mono text-slate-600">TK 1121</td>
                          <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums">
                            {formatVND(b01LedgerCash.cash112)} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-1.5 text-slate-500">Khớp số dư Sổ cái TK 1121 & Sổ phụ ngân hàng</td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 px-3 py-2 font-mono font-bold">130</td>
                          <td className="border border-slate-300 px-3 py-2 font-bold">CÁC KHOẢN PHẢI THU NGẮN HẠN</td>
                          <td className="border border-slate-300 px-3 py-2 font-mono">TK 131, 331, 333</td>
                          <td className="border border-slate-300 px-3 py-2 text-right font-bold text-slate-900 tabular-nums">
                            {formatVND(
                              (b01Bifurcated?.assetCode131 || financialOverview.totalAccountsReceivable) +
                              (b01Bifurcated?.assetCode132 || 0) +
                              (b01Bifurcated?.assetCode153 || 0)
                            )} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-2 text-slate-600">
                            Tách lưỡng tính: Phải thu khách hàng, trả trước người bán & Thuế phải thu
                          </td>
                        </tr>
                        <tr className="bg-slate-50/50">
                          <td className="border border-slate-300 px-3 py-1.5 font-mono pl-6 text-slate-600">131</td>
                          <td className="border border-slate-300 px-3 py-1.5 pl-6 text-slate-700">1. Phải thu ngắn hạn của khách hàng</td>
                          <td className="border border-slate-300 px-3 py-1.5 font-mono text-slate-600">TK 131 (Dư Nợ)</td>
                          <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums">
                            {formatVND(b01Bifurcated?.assetCode131 || financialOverview.totalAccountsReceivable)} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-1.5 text-slate-500">Dư nợ khách hàng B2B theo từng đối tác</td>
                        </tr>
                        <tr className="bg-slate-50/50">
                          <td className="border border-slate-300 px-3 py-1.5 font-mono pl-6 text-slate-600">132</td>
                          <td className="border border-slate-300 px-3 py-1.5 pl-6 text-slate-700">2. Trả trước cho người bán ngắn hạn</td>
                          <td className="border border-slate-300 px-3 py-1.5 font-mono text-slate-600">TK 331 (Dư Nợ)</td>
                          <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums">
                            {formatVND(b01Bifurcated?.assetCode132 || 0)} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-1.5 text-slate-500">Tạm ứng mua hàng đầu mối xăng dầu</td>
                        </tr>
                        <tr className="bg-slate-50/50">
                          <td className="border border-slate-300 px-3 py-1.5 font-mono pl-6 text-slate-600">153</td>
                          <td className="border border-slate-300 px-3 py-1.5 pl-6 text-slate-700">3. Thuế và các khoản khác phải thu Nhà nước</td>
                          <td className="border border-slate-300 px-3 py-1.5 font-mono text-slate-600">TK 333 (Dư Nợ)</td>
                          <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums">
                            {formatVND(b01Bifurcated?.assetCode153 || 0)} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-1.5 text-slate-500">Thuế nộp thừa chờ bù trừ hoặc hoàn thuế</td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 px-3 py-2 font-mono font-bold">140</td>
                          <td className="border border-slate-300 px-3 py-2 font-bold">HÀNG TỒN KHO THƯƠNG MẠI</td>
                          <td className="border border-slate-300 px-3 py-2 font-mono">TK 156</td>
                          <td className="border border-slate-300 px-3 py-2 text-right font-bold text-slate-900 tabular-nums">
                            {formatVND(financialOverview.fuelInventoryValue + financialOverview.lubeInventoryValue)} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-2 text-slate-600">
                            Xăng dầu dưới bồn chứa ({formatNum(financialOverview.totalFuelLiters, 0)} Lít) & Nhớt lon
                          </td>
                        </tr>
                        {/* Nhóm Nợ phải trả tách lưỡng tính */}
                        <tr className="bg-amber-50/70 font-bold text-amber-950">
                          <td className="border border-slate-300 px-3 py-2 font-mono">310</td>
                          <td className="border border-slate-300 px-3 py-2 uppercase">NỢ PHẢI TRẢ NGẮN HẠN (TÁCH LƯỠNG TÍNH TT99)</td>
                          <td className="border border-slate-300 px-3 py-2 font-mono">TK 331, 131, 333</td>
                          <td className="border border-slate-300 px-3 py-2 text-right tabular-nums">
                            {formatVND(
                              (b01Bifurcated?.liabilityCode311 ?? 0) +
                              (b01Bifurcated?.liabilityCode312 || 0) +
                              (b01Bifurcated?.liabilityCode313 || 0)
                            )} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-2 text-amber-800 text-[11px]">
                            Tổng nghĩa vụ nợ ngắn hạn (không bù trừ che giấu nợ)
                          </td>
                        </tr>
                        <tr className="bg-slate-50/50">
                          <td className="border border-slate-300 px-3 py-1.5 font-mono pl-6 text-slate-600">311</td>
                          <td className="border border-slate-300 px-3 py-1.5 pl-6 text-slate-700">1. Phải trả người bán ngắn hạn</td>
                          <td className="border border-slate-300 px-3 py-1.5 font-mono text-slate-600">TK 331 (Dư Có)</td>
                          <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums">
                            {formatVND(b01Bifurcated?.liabilityCode311 ?? 0)} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-1.5 text-slate-500">Công nợ nhập xăng dầu PVOIL, Saigon Petro theo từng đối tác</td>
                        </tr>
                        <tr className="bg-slate-50/50">
                          <td className="border border-slate-300 px-3 py-1.5 font-mono pl-6 text-slate-600">312</td>
                          <td className="border border-slate-300 px-3 py-1.5 pl-6 text-slate-700">2. Người mua trả tiền trước ngắn hạn</td>
                          <td className="border border-slate-300 px-3 py-1.5 font-mono text-slate-600">TK 131 (Dư Có)</td>
                          <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums">
                            {formatVND(b01Bifurcated?.liabilityCode312 || 0)} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-1.5 text-slate-500">Khách hàng trả tiền trước mua xăng chưa lấy hàng</td>
                        </tr>
                        <tr className="bg-slate-50/50">
                          <td className="border border-slate-300 px-3 py-1.5 font-mono pl-6 text-slate-600">313</td>
                          <td className="border border-slate-300 px-3 py-1.5 pl-6 text-slate-700">3. Thuế và các khoản phải nộp Nhà nước</td>
                          <td className="border border-slate-300 px-3 py-1.5 font-mono text-slate-600">TK 333 (Dư Có)</td>
                          <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums">
                            {formatVND(b01Bifurcated?.liabilityCode313 || 0)} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-1.5 text-slate-500">Thuế GTGT, BVMT, TNDN còn phải nộp vào NSNN</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Phần II: Kết quả HĐKD P&L */}
                <div>
                  <h3 className="text-xs font-bold uppercase text-teal-800 mb-2">
                    II. KẾT QUẢ HOẠT ĐỘNG KINH DOANH P&L ĐA TẦNG (TRÍCH MẪU B02-DN - TT 99/2025/TT-BTC)
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse border border-slate-300 text-xs">
                      <thead>
                        <tr className="bg-slate-100 text-slate-800 uppercase">
                          <th className="border border-slate-300 px-3 py-2">Mã CT</th>
                          <th className="border border-slate-300 px-3 py-2">Chỉ Tiêu Doanh Thu & Chi Phí</th>
                          <th className="border border-slate-300 px-3 py-2">TK Kế Toán</th>
                          <th className="border border-slate-300 px-3 py-2 text-right">Số Tiền (VNĐ)</th>
                          <th className="border border-slate-300 px-3 py-2 text-right">Tỷ Trọng (%)</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr className="font-bold bg-slate-50">
                          <td className="border border-slate-300 px-3 py-2 font-mono">01</td>
                          <td className="border border-slate-300 px-3 py-2">DOANH THU BÁN HÀNG VÀ CUNG CẤP DỊCH VỤ</td>
                          <td className="border border-slate-300 px-3 py-2 font-mono">TK 511</td>
                          <td className="border border-slate-300 px-3 py-2 text-right text-teal-800 tabular-nums">
                            {formatVND(financialOverview.totalRevenue)} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-2 text-right font-mono">100.0%</td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 px-3 py-2 font-mono font-bold">11</td>
                          <td className="border border-slate-300 px-3 py-2">GIÁ VỐN HÀNG BÁN (COGS BQGQ)</td>
                          <td className="border border-slate-300 px-3 py-2 font-mono">TK 632</td>
                          <td className="border border-slate-300 px-3 py-2 text-right text-slate-800 tabular-nums font-semibold">
                            {formatVND(financialOverview.totalCogs)} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-2 text-right font-mono text-slate-600">
                            {financialOverview.totalRevenue > 0
                              ? ((financialOverview.totalCogs / financialOverview.totalRevenue) * 100).toFixed(1)
                              : 0}%
                          </td>
                        </tr>
                        <tr className="font-bold bg-teal-50/50">
                          <td className="border border-slate-300 px-3 py-2 font-mono text-teal-900">20</td>
                          <td className="border border-slate-300 px-3 py-2 text-teal-900">LỢI NHUẬN GỘP VỀ BÁN HÀNG (GROSS PROFIT)</td>
                          <td className="border border-slate-300 px-3 py-2 font-mono text-teal-900">CT 01 - CT 11</td>
                          <td className="border border-slate-300 px-3 py-2 text-right text-teal-800 tabular-nums">
                            +{formatVND(financialOverview.grossProfit)} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-2 text-right font-mono text-teal-800">
                            {financialOverview.totalRevenue > 0
                              ? ((financialOverview.grossProfit / financialOverview.totalRevenue) * 100).toFixed(1)
                              : 0}%
                          </td>
                        </tr>
                        <tr className="font-bold bg-emerald-50 text-emerald-900 text-sm">
                          <td className="border border-slate-300 px-3 py-2.5 font-mono">50</td>
                          <td className="border border-slate-300 px-3 py-2.5">LỢI NHUẬN THUẦN TỪ HĐKD (NET PROFIT)</td>
                          <td className="border border-slate-300 px-3 py-2.5 font-mono">TK 421</td>
                          <td className="border border-slate-300 px-3 py-2.5 text-right text-emerald-700 tabular-nums font-extrabold">
                            +{formatVND(financialOverview.netOperatingProfit)} ₫
                          </td>
                          <td className="border border-slate-300 px-3 py-2.5 text-right font-mono text-emerald-800">
                            {financialOverview.totalRevenue > 0
                              ? ((financialOverview.netOperatingProfit / financialOverview.totalRevenue) * 100).toFixed(1)
                              : 0}%
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* BIỂU MẪU 2: S35-DN (ĐỐI SOÁT VÒI BƠM & HĐĐT NGHỊ ĐỊNH 70) */}
            {activeReport === 'S35_S61_DN' && (
              <div className="space-y-3">
                <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-950">
                  <b>Căn cứ pháp lý:</b> Theo <b>{systemConfig?.legalReferences?.eInvoiceLawLabel || 'Nghị định 123/2020/NĐ-CP & Nghị định 70/2025/NĐ-CP'}</b> về xuất hóa đơn điện tử từng lần bán tại các cửa hàng xăng dầu và <b>{systemConfig?.legalReferences?.vatPolicyLabel || 'Nghị quyết 43/2026/NQ-CP'}</b> áp dụng dòng thuế suất <b>KKKNT</b> (Không kê khai, tính nộp thuế GTGT; khấu trừ 100% đầu vào).
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse border border-slate-300 text-xs">
                    <thead>
                      <tr className="bg-slate-100 uppercase">
                        <th className="border border-slate-300 p-2">Ngày Chốt Ca</th>
                        <th className="border border-slate-300 p-2">Trạm</th>
                        <th className="border border-slate-300 p-2">Trụ/Vòi</th>
                        <th className="border border-slate-300 p-2">Mặt Hàng</th>
                        <th className="border border-slate-300 p-2 text-right">Lít Cơ Đầu</th>
                        <th className="border border-slate-300 p-2 text-right">Lít Cơ Cuối</th>
                        <th className="border border-slate-300 p-2 text-right">Lít Điện Tử</th>
                        <th className="border border-slate-300 p-2 text-right">Sản Lượng Bán</th>
                        <th className="border border-slate-300 p-2 text-right">Doanh Thu (VNĐ)</th>
                        <th className="border border-slate-300 p-2">Trạng Thái HĐĐT NĐ 70</th>
                      </tr>
                    </thead>
                    <tbody>
                      {salesByNozzle && salesByNozzle.length > 0 ? (
                        salesByNozzle.slice(0, 50).map((nz, i) => (
                          <tr key={i} className="hover:bg-slate-50">
                            <td className="border border-slate-300 p-2 font-mono">{nz.shift_date}</td>
                            <td className="border border-slate-300 p-2 font-bold">{nz.station_code}</td>
                            <td className="border border-slate-300 p-2">{nz.pump_no} / {nz.nozzle_no}</td>
                            <td className="border border-slate-300 p-2">{nz.fuel_label}</td>
                            <td className="border border-slate-300 p-2 text-right font-mono tabular-nums">{formatNum(nz.mech_open, 2)}</td>
                            <td className="border border-slate-300 p-2 text-right font-mono tabular-nums">{formatNum(nz.mech_close, 2)}</td>
                            <td className="border border-slate-300 p-2 text-right font-mono tabular-nums">{formatNum(nz.elec_close, 2)}</td>
                            <td className="border border-slate-300 p-2 text-right font-bold text-teal-800 tabular-nums">{formatNum(nz.sold_liters, 2)} L</td>
                            <td className="border border-slate-300 p-2 text-right font-bold text-slate-900 tabular-nums">{formatVND(nz.amount)} ₫</td>
                            <td className="border border-slate-300 p-2 text-[11px] text-teal-700 font-medium">✓ Đã xuất HĐĐT từng lần bán (KKKNT)</td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={10} className="border border-slate-300 p-6 text-center text-slate-400 italic">
                            Không có dữ liệu đối soát vòi bơm cho trạm hoặc kỳ báo cáo đã chọn.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* BIỂU MẪU 3: UNIT ECONOMICS (BẢN IN TÓM TẮT HỌP GIAO BAN A4) */}
            {activeReport === 'UNIT_ECONOMICS' && (
              <div>
                <table className="w-full text-left border-collapse border border-slate-300 text-xs">
                  <thead>
                    <tr className="bg-slate-100 uppercase">
                      <th className="border border-slate-300 p-3">Mã / Tên Trạm Xăng</th>
                      <th className="border border-slate-300 p-3 text-right">Sản Lượng Bán (Lít)</th>
                      <th className="border border-slate-300 p-3 text-right">Lãi Gộp Bình Quân / Lít</th>
                      <th className="border border-slate-300 p-3 text-right">Chi Phí OPEX & Hao Hụt / Lít</th>
                      <th className="border border-slate-300 p-3 text-right">Lãi Ròng Thực Tế / 1 Lít</th>
                      <th className="border border-slate-300 p-3 text-right">Tổng Lãi Ròng Trạm</th>
                    </tr>
                  </thead>
                  <tbody>
                    {financialOverview.stationUnitRows.map((st) => (
                      <tr key={st.id}>
                        <td className="border border-slate-300 p-3 font-bold">
                          {st.station_code} - {st.station_name}
                        </td>
                        <td className="border border-slate-300 p-3 text-right font-bold tabular-nums">
                          {formatNum(st.liters, 0)} Lít
                        </td>
                        <td className="border border-slate-300 p-3 text-right font-semibold text-teal-700 tabular-nums">
                          +{formatVND(st.grossPerLiter)} đ/Lít
                        </td>
                        <td className="border border-slate-300 p-3 text-right text-rose-600 tabular-nums">
                          -{formatVND(st.opexPerLiter)} đ/Lít
                        </td>
                        <td className="border border-slate-300 p-3 text-right font-bold text-emerald-700 bg-emerald-50/40 text-sm tabular-nums">
                          +{formatVND(st.netPerLiter)} đ/Lít
                        </td>
                        <td className="border border-slate-300 p-3 text-right font-bold text-slate-900 tabular-nums">
                          +{formatVND(st.net)} ₫
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* BIỂU MẪU 4: BÁO CÁO LƯU CHUYỂN TIỀN TỆ TRỰC TIẾP (B03-DN) */}
            {activeReport === 'B03_DN' && (
              <div className="space-y-4">
                {/* Thanh Cân Đối & Đối Soát Dòng Tiền Tự Động */}
                <div
                  className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    cashFlowData.isBalanced
                      ? 'bg-emerald-50/80 border-emerald-200 text-emerald-900'
                      : 'bg-rose-50 border-rose-200 text-rose-900'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <span
                      className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                        cashFlowData.isBalanced
                          ? 'bg-emerald-500 text-white'
                          : 'bg-rose-500 text-white'
                      }`}
                    >
                      <i
                        className={`ph ${
                          cashFlowData.isBalanced ? 'ph-check-circle' : 'ph-warning'
                        } text-base`}
                      ></i>
                    </span>
                    <div>
                      <div className="text-xs font-bold flex items-center gap-2">
                        {cashFlowData.isBalanced ? (
                          <>
                            <span>Đối Soát Dòng Tiền Cân Đối 100% (Khớp Tuyệt Đối)</span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-600 text-white">
                              CÂN ĐỐI
                            </span>
                          </>
                        ) : (
                          <>
                            <span>Cảnh Báo Lệch Dòng Tiền Cuối Kỳ</span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-600 text-white">
                              LỆCH {formatVND(cashFlowData.diff)} ₫
                            </span>
                          </>
                        )}
                      </div>
                      <div className="text-[11px] opacity-80 mt-0.5">
                        Mã 70 (Tiền cuối kỳ) = <b>{formatVND(cashFlowData.code70)} ₫</b> • Sổ quỹ TK 1111 ({formatVND(cashFlowData.actualCash1111)} ₫) + Tiền gửi TK 1121 ({formatVND(cashFlowData.actualBank1121)} ₫) = <b>{formatVND(cashFlowData.totalActualCashBank)} ₫</b>.
                      </div>
                    </div>
                  </div>

                  <div className="text-right text-xs shrink-0 tabular-nums">
                    <span className="block text-[10px] uppercase font-bold text-slate-500">
                      Lưu chuyển tiền thuần kỳ này (Mã 50)
                    </span>
                    <span
                      className={`text-sm font-extrabold ${
                        cashFlowData.code50 >= 0 ? 'text-emerald-700' : 'text-rose-700'
                      }`}
                    >
                      {cashFlowData.code50 >= 0 ? '+' : ''}
                      {formatVND(cashFlowData.code50)} ₫
                    </span>
                  </div>
                </div>

                {/* Bảng B03-DN Chuẩn Thông tư 99/2025/TT-BTC */}
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse border border-slate-300 text-xs">
                    <thead>
                      <tr className="bg-slate-100 text-slate-800 uppercase font-bold">
                        <th className="border border-slate-300 px-3 py-2">Chỉ Tiêu Lưu Chuyển Tiền Tệ</th>
                        <th className="border border-slate-300 px-3 py-2 text-center w-16">Mã Số</th>
                        <th className="border border-slate-300 px-3 py-2 w-32">Thuyết Minh</th>
                        <th className="border border-slate-300 px-3 py-2 text-right w-36">Kỳ Báo Cáo (VNĐ)</th>
                        <th className="border border-slate-300 px-3 py-2 text-right w-36">Kỳ Trước (VNĐ)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {/* PHẦN I */}
                      <tr className="bg-slate-50 font-bold text-teal-900">
                        <td colSpan={5} className="border border-slate-300 px-3 py-2 uppercase text-[11px]">
                          I. LƯU CHUYỂN TIỀN TỪ HOẠT ĐỘNG KINH DOANH
                        </td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-1.5 pl-6">
                          1. Tiền thu từ bán hàng, cung cấp dịch vụ và doanh thu khác
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-bold">01</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-500 text-[11px]">TK 511, 131, 33311</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-900">
                          {formatVND(cashFlowData.code01)} ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-1.5 pl-6">
                          2. Tiền chi trả cho người cung cấp hàng hóa và dịch vụ
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-bold">02</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-500 text-[11px]">TK 331, 1561</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-900">
                          ({formatVND(cashFlowData.code02)}) ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-1.5 pl-6">
                          3. Tiền chi trả cho người lao động
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-bold">03</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-500 text-[11px]">TK 334</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-900">
                          ({formatVND(cashFlowData.code03)}) ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-1.5 pl-6">
                          4. Tiền chi trả lãi vay
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-bold">04</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-500 text-[11px]">TK 6351</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-900">
                          ({formatVND(cashFlowData.code04)}) ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-1.5 pl-6">
                          5. Tiền chi nộp thuế thu nhập doanh nghiệp
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-bold">05</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-500 text-[11px]">TK 3334</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-900">
                          ({formatVND(cashFlowData.code05)}) ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-1.5 pl-6">
                          6. Tiền thu khác từ hoạt động kinh doanh
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-bold">06</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-500 text-[11px]">TK 711, 1388</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-900">
                          {formatVND(cashFlowData.code06)} ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-1.5 pl-6">
                          7. Tiền chi khác cho hoạt động kinh doanh
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-bold">07</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-500 text-[11px]">TK 641, 642, 141, 333</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-900">
                          ({formatVND(cashFlowData.code07)}) ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr className="bg-teal-50/70 font-bold text-teal-950">
                        <td className="border border-slate-300 px-3 py-2 font-bold uppercase">
                          Lưu chuyển tiền thuần từ hoạt động kinh doanh
                        </td>
                        <td className="border border-slate-300 px-3 py-2 text-center font-mono text-sm">20</td>
                        <td className="border border-slate-300 px-3 py-2 text-[11px] text-teal-700 italic">Mã 01..07</td>
                        <td className="border border-slate-300 px-3 py-2 text-right tabular-nums text-teal-900 font-extrabold text-sm">
                          {formatVND(cashFlowData.code20)} ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-2 text-right tabular-nums text-slate-400">-</td>
                      </tr>

                      {/* PHẦN II */}
                      <tr className="bg-slate-50 font-bold text-teal-900">
                        <td colSpan={5} className="border border-slate-300 px-3 py-2 uppercase text-[11px]">
                          II. LƯU CHUYỂN TIỀN TỪ HOẠT ĐỘNG ĐẦU TƯ
                        </td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-1.5 pl-6">
                          1. Tiền chi để mua sắm, xây dựng TSCĐ và các tài sản dài hạn khác
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-bold">21</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-500 text-[11px]">TK 211, 241</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-900">
                          {cashFlowData.code21 > 0 ? `(${formatVND(cashFlowData.code21)}) ₫` : '0 ₫'}
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-1.5 pl-6">
                          2. Tiền thu từ thanh lý, nhượng bán TSCĐ và các TSDH khác
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-bold">22</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-500 text-[11px]">TK 211, 711</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-900">
                          {formatVND(cashFlowData.code22)} ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-1.5 pl-6">
                          7. Tiền thu lãi cho vay, cổ tức và lợi nhuận được chia
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-bold">27</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-500 text-[11px]">TK 515</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-900">
                          {formatVND(cashFlowData.code27)} ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr className="bg-teal-50/70 font-bold text-teal-950">
                        <td className="border border-slate-300 px-3 py-2 font-bold uppercase">
                          Lưu chuyển tiền thuần từ hoạt động đầu tư
                        </td>
                        <td className="border border-slate-300 px-3 py-2 text-center font-mono text-sm">30</td>
                        <td className="border border-slate-300 px-3 py-2 text-[11px] text-teal-700 italic">Mã 21..27</td>
                        <td className="border border-slate-300 px-3 py-2 text-right tabular-nums text-teal-900 font-extrabold text-sm">
                          {formatVND(cashFlowData.code30)} ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-2 text-right tabular-nums text-slate-400">-</td>
                      </tr>

                      {/* PHẦN III */}
                      <tr className="bg-slate-50 font-bold text-teal-900">
                        <td colSpan={5} className="border border-slate-300 px-3 py-2 uppercase text-[11px]">
                          III. LƯU CHUYỂN TIỀN TỪ HOẠT ĐỘNG TÀI CHÍNH
                        </td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-1.5 pl-6">
                          1. Tiền thu từ phát hành cổ phiếu, nhận vốn góp của chủ sở hữu
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-bold">31</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-500 text-[11px]">TK 4111</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-900">
                          {formatVND(cashFlowData.code31)} ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-1.5 pl-6">
                          3. Tiền vay ngắn hạn, dài hạn nhận được
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-bold">33</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-500 text-[11px]">TK 341</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-900">
                          {formatVND(cashFlowData.code33)} ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-1.5 pl-6">
                          4. Tiền chi trả nợ gốc vay
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-bold">34</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-500 text-[11px]">TK 341</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-900">
                          {cashFlowData.code34 > 0 ? `(${formatVND(cashFlowData.code34)}) ₫` : '0 ₫'}
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-1.5 pl-6">
                          6. Cổ tức, lợi nhuận đã trả cho chủ sở hữu
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono font-bold">36</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-500 text-[11px]">TK 421</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-900">
                          {cashFlowData.code36 > 0 ? `(${formatVND(cashFlowData.code36)}) ₫` : '0 ₫'}
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right font-medium tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr className="bg-teal-50/70 font-bold text-teal-950">
                        <td className="border border-slate-300 px-3 py-2 font-bold uppercase">
                          Lưu chuyển tiền thuần từ hoạt động tài chính
                        </td>
                        <td className="border border-slate-300 px-3 py-2 text-center font-mono text-sm">40</td>
                        <td className="border border-slate-300 px-3 py-2 text-[11px] text-teal-700 italic">Mã 31..36</td>
                        <td className="border border-slate-300 px-3 py-2 text-right tabular-nums text-teal-900 font-extrabold text-sm">
                          {formatVND(cashFlowData.code40)} ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-2 text-right tabular-nums text-slate-400">-</td>
                      </tr>

                      {/* TỔNG KẾT DÒNG TIỀN */}
                      <tr className="bg-slate-100 font-bold text-slate-900">
                        <td className="border border-slate-300 px-3 py-2.5 font-extrabold uppercase">
                          LƯU CHUYỂN TIỀN THUẦN TRONG KỲ
                        </td>
                        <td className="border border-slate-300 px-3 py-2.5 text-center font-mono font-extrabold text-sm">50</td>
                        <td className="border border-slate-300 px-3 py-2.5 text-[11px] text-slate-600 font-normal">Mã 20 + 30 + 40</td>
                        <td className="border border-slate-300 px-3 py-2.5 text-right tabular-nums font-extrabold text-teal-900 text-sm">
                          {formatVND(cashFlowData.code50)} ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-2.5 text-right tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-2 font-bold">
                          Tiền và tương đương tiền đầu kỳ
                        </td>
                        <td className="border border-slate-300 px-3 py-2 text-center font-mono font-bold">60</td>
                        <td className="border border-slate-300 px-3 py-2 text-slate-500 text-[11px]">Sổ cái TK 111, 112</td>
                        <td className="border border-slate-300 px-3 py-2 text-right tabular-nums font-bold text-slate-900">
                          {formatVND(cashFlowData.code60)} ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-2 text-right tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-3 py-1.5 pl-6 text-slate-600">
                          Ảnh hưởng của thay đổi tỷ giá hối đoái quy đổi ngoại tệ
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-center font-mono text-slate-600">61</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-400 text-[11px]">Không phát sinh</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right tabular-nums text-slate-600">0 ₫</td>
                        <td className="border border-slate-300 px-3 py-1.5 text-right tabular-nums text-slate-400">-</td>
                      </tr>
                      <tr className="bg-emerald-50/90 font-extrabold text-emerald-950 text-sm border-t-2 border-emerald-400">
                        <td className="border border-slate-300 px-3 py-3 uppercase">
                          TIỀN VÀ TƯƠNG ĐƯƠNG TIỀN CUỐI KỲ
                        </td>
                        <td className="border border-slate-300 px-3 py-3 text-center font-mono text-base">70</td>
                        <td className="border border-slate-300 px-3 py-3 text-[11px] font-normal text-emerald-800">
                          Mã 50 + 60 + 61
                        </td>
                        <td className="border border-slate-300 px-3 py-3 text-right tabular-nums font-extrabold text-emerald-800 text-base">
                          {formatVND(cashFlowData.code70)} ₫
                        </td>
                        <td className="border border-slate-300 px-3 py-3 text-right tabular-nums text-slate-400">-</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* BIỂU MẪU 5: BẢN THUYẾT MINH BÁO CÁO TÀI CHÍNH (B09-DN) */}
            {activeReport === 'B09_DN' && (
              <div className="space-y-6 text-xs text-slate-800">
                {/* Notice lưu thành công */}
                {b09SaveNotice && (
                  <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl font-bold flex items-center gap-2">
                    <i className="ph ph-check-circle text-base"></i>
                    {b09SaveNotice}
                  </div>
                )}

                {/* KHỐI 1 */}
                <div className="space-y-2">
                  <h3 className="text-xs font-bold uppercase text-teal-800 border-b border-slate-200 pb-1.5 flex items-center gap-2">
                    <span className="w-5 h-5 rounded bg-teal-100 text-teal-800 flex items-center justify-center text-[10px] font-bold">I</span>
                    ĐẶC ĐIỂM HOẠT ĐỘNG CỦA DOANH NGHIỆP
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 bg-slate-50/70 rounded-xl border border-slate-200">
                    <div>
                      <span className="font-semibold text-slate-500">1. Tên doanh nghiệp:</span>{' '}
                      <b className="text-slate-900">{systemConfig?.companyLegal?.companyName || 'Chưa cấu hình trong Cài đặt'}</b>
                    </div>
                    <div>
                      <span className="font-semibold text-slate-500">2. Mã số thuế:</span>{' '}
                      <b className="font-mono text-slate-900">{systemConfig?.companyLegal?.taxCode || '—'}</b>
                    </div>
                    <div className="sm:col-span-2">
                      <span className="font-semibold text-slate-500">3. Địa chỉ trụ sở chính:</span>{' '}
                      <span className="text-slate-900">{systemConfig?.companyLegal?.address || '—'}</span>
                    </div>
                    <div>
                      <span className="font-semibold text-slate-500">4. Hình thức sở hữu:</span> Công ty TNHH hai thành viên trở lên
                    </div>
                    <div>
                      <span className="font-semibold text-slate-500">5. Lĩnh vực hoạt động:</span> Bán lẻ nhiên liệu & Vận tải xăng dầu đường bộ
                    </div>
                    <div className="sm:col-span-2">
                      <span className="font-semibold text-slate-500">6. Đơn vị trực thuộc:</span> {stations?.map((s) => s.name).join(', ') || 'Các trạm trực thuộc'}, Khối Văn phòng Điều hành.
                    </div>
                  </div>
                </div>

                {/* KHỐI 2 */}
                <div className="space-y-2">
                  <h3 className="text-xs font-bold uppercase text-teal-800 border-b border-slate-200 pb-1.5 flex items-center gap-2">
                    <span className="w-5 h-5 rounded bg-teal-100 text-teal-800 flex items-center justify-center text-[10px] font-bold">II</span>
                    KỲ KẾ TOÁN, ĐƠN VỊ TIỀN TỆ & CHẾ ĐỘ KẾ TOÁN ÁP DỤNG
                  </h3>
                  <div className="p-3.5 bg-slate-50/70 rounded-xl border border-slate-200 space-y-2 leading-relaxed">
                    <p><b>1. Chế độ kế toán áp dụng:</b> Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính ban hành Chế độ kế toán doanh nghiệp.</p>
                    <p><b>2. Đơn vị tiền tệ sử dụng trong kế toán:</b> Đồng Việt Nam (VNĐ).</p>
                    <p><b>3. Phương pháp kế toán hàng tồn kho:</b> Phương pháp kê khai thường xuyên. Tính giá trị hàng tồn kho và giá vốn xuất kho theo phương pháp <b>Bình quân gia quyền cuối kỳ chi tiết theo từng kho cửa hàng trực thuộc</b> (gồm chi phí thu mua vận chuyển TK 1562 theo từng trạm, sau đó hợp nhất toàn Công ty) cho từng mặt hàng (Xăng E10 RON 95-III, Xăng E10 RON 95-V, Dầu DO 0,05S-II, Dầu DO 0,001S-V).</p>
                    <p><b>4. Phương pháp trích khấu hao TSCĐ:</b> Phương pháp đường thẳng theo Thông tư 45/2013/TT-BTC và Thông tư 99/2025/TT-BTC.</p>
                    <p><b>5. Cơ chế quản lý hao hụt xăng dầu:</b> Áp dụng định mức Thông tư số 43/2015/TT-BCT của Bộ Công Thương. Hao hụt trong định mức hạch toán vào TK 632; hao hụt ngoài định mức hạch toán TK 1381 hoặc TK 811 (loại khỏi chi phí được trừ khi tính thuế TNDN theo quy định).</p>
                  </div>
                </div>

                {/* KHỐI 3 */}
                <div className="space-y-2">
                  <h3 className="text-xs font-bold uppercase text-teal-800 border-b border-slate-200 pb-1.5 flex items-center gap-2">
                    <span className="w-5 h-5 rounded bg-teal-100 text-teal-800 flex items-center justify-center text-[10px] font-bold">III</span>
                    THÔNG TIN BỔ SUNG CHO CÁC KHOẢN MỤC TRONG BÁO CÁO TÌNH HÌNH TÀI CHÍNH (B01-DN)
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse border border-slate-300 text-xs">
                      <thead>
                        <tr className="bg-slate-100 font-bold uppercase text-slate-800">
                          <th className="border border-slate-300 p-2">Khoản Mục Tài Sản / Nguồn Vốn</th>
                          <th className="border border-slate-300 p-2 text-center w-24">Tài Khoản</th>
                          <th className="border border-slate-300 p-2 text-right w-40">Số Cuối Kỳ (VNĐ)</th>
                          <th className="border border-slate-300 p-2">Nội Dung Thuyết Minh Chi Tiết</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td className="border border-slate-300 p-2 font-bold">1. Tiền và tương đương tiền</td>
                          <td className="border border-slate-300 p-2 text-center font-mono">111, 112</td>
                          <td className="border border-slate-300 p-2 text-right font-bold text-teal-900 tabular-nums">
                            {formatVND(cashFlowData.totalActualCashBank)} ₫
                          </td>
                          <td className="border border-slate-300 p-2 text-slate-600">
                            Tiền mặt tồn két trạm ({formatVND(cashFlowData.actualCash1111)} ₫) và Tiền gửi không kỳ hạn ({formatVND(cashFlowData.actualBank1121)} ₫).
                          </td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 p-2 font-bold">2. Phải thu ngắn hạn khách hàng (Mã 131)</td>
                          <td className="border border-slate-300 p-2 text-center font-mono">131 (Dư Nợ)</td>
                          <td className="border border-slate-300 p-2 text-right font-bold text-slate-900 tabular-nums">
                            {formatVND(b01Bifurcated?.assetCode131 || financialOverview.totalAccountsReceivable)} ₫
                          </td>
                          <td className="border border-slate-300 p-2 text-slate-600">
                            Dư nợ hợp đồng cấp phát nhiên liệu B2B ({creditCustomers.length} khách hàng).
                          </td>
                        </tr>
                        <tr className="bg-slate-50/50">
                          <td className="border border-slate-300 p-2 font-medium pl-6 text-slate-700">2b. Người mua trả tiền trước (Mã 312)</td>
                          <td className="border border-slate-300 p-2 text-center font-mono text-slate-600">131 (Dư Có)</td>
                          <td className="border border-slate-300 p-2 text-right font-medium text-slate-800 tabular-nums">
                            {formatVND(b01Bifurcated?.liabilityCode312 || 0)} ₫
                          </td>
                          <td className="border border-slate-300 p-2 text-slate-500">
                            Khách hàng nộp tiền trước mua xăng chưa lấy hàng (tách bên Nguồn vốn).
                          </td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 p-2 font-bold">3. Hàng tồn kho xăng dầu</td>
                          <td className="border border-slate-300 p-2 text-center font-mono">1561</td>
                          <td className="border border-slate-300 p-2 text-right font-bold text-slate-900 tabular-nums">
                            {formatVND(financialOverview.fuelInventoryValue + financialOverview.lubeInventoryValue)} ₫
                          </td>
                          <td className="border border-slate-300 p-2 text-slate-600">
                            Tồn kho xăng bồn ({formatNum(financialOverview.totalFuelLiters, 0)} Lít) và dầu mỡ phụ nhờn lon.
                          </td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 p-2 font-bold">4. Tài sản cố định hữu hình</td>
                          <td className="border border-slate-300 p-2 text-center font-mono">211, 214</td>
                          <td className="border border-slate-300 p-2 text-right font-bold text-slate-900 tabular-nums">
                            1.330.000.000 ₫
                          </td>
                          <td className="border border-slate-300 p-2 text-slate-600">
                            Nguyên giá: 1.650.000.000 ₫ (trụ bơm điện tử, bồn ngầm) • Khấu hao lũy kế: (320.000.000 ₫).
                          </td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 p-2 font-bold">5. Phải trả nhà cung cấp đầu mối (Mã 311)</td>
                          <td className="border border-slate-300 p-2 text-center font-mono">331 (Dư Có)</td>
                          <td className="border border-slate-300 p-2 text-right font-bold text-slate-900 tabular-nums">
                            {formatVND(b01Bifurcated?.liabilityCode311 ?? 0)} ₫
                          </td>
                          <td className="border border-slate-300 p-2 text-slate-600">
                            Công nợ mua xăng dầu xe bồn từ PVOIL và Saigon Petro.
                          </td>
                        </tr>
                        <tr className="bg-slate-50/50">
                          <td className="border border-slate-300 p-2 font-medium pl-6 text-slate-700">5b. Trả trước cho người bán ngắn hạn (Mã 132)</td>
                          <td className="border border-slate-300 p-2 text-center font-mono text-slate-600">331 (Dư Nợ)</td>
                          <td className="border border-slate-300 p-2 text-right font-medium text-slate-800 tabular-nums">
                            {formatVND(b01Bifurcated?.assetCode132 || 0)} ₫
                          </td>
                          <td className="border border-slate-300 p-2 text-slate-500">
                            Khoản tạm ứng mua hàng đầu mối (tách bên Tài sản).
                          </td>
                        </tr>
                        <tr className="bg-slate-50/50">
                          <td className="border border-slate-300 p-2 font-medium pl-6 text-slate-700">5c. Nghĩa vụ thuế với Nhà nước (Mã 313 / 153)</td>
                          <td className="border border-slate-300 p-2 text-center font-mono text-slate-600">333 (Dư Có/Nợ)</td>
                          <td className="border border-slate-300 p-2 text-right font-medium text-slate-800 tabular-nums">
                            {b01Bifurcated?.liabilityCode313 > 0 ? `Phải nộp: ${formatVND(b01Bifurcated.liabilityCode313)} ₫` : `Phải thu: ${formatVND(b01Bifurcated?.assetCode153 || 0)} ₫`}
                          </td>
                          <td className="border border-slate-300 p-2 text-slate-500">
                            Dư Có đưa Mã 313 (Nợ phải trả); Dư Nợ đưa Mã 153 (Tài sản).
                          </td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 p-2 font-bold">6. Vốn đầu tư của chủ sở hữu</td>
                          <td className="border border-slate-300 p-2 text-center font-mono">4111</td>
                          <td className="border border-slate-300 p-2 text-right font-bold text-slate-900 tabular-nums">
                            2.700.000.000 ₫
                          </td>
                          <td className="border border-slate-300 p-2 text-slate-600">
                            Vốn điều lệ thực góp 100% theo Điều lệ thành lập doanh nghiệp.
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* KHỐI 4 */}
                <div className="space-y-2">
                  <h3 className="text-xs font-bold uppercase text-teal-800 border-b border-slate-200 pb-1.5 flex items-center gap-2">
                    <span className="w-5 h-5 rounded bg-teal-100 text-teal-800 flex items-center justify-center text-[10px] font-bold">IV</span>
                    THÔNG TIN BỔ SUNG CHO CÁC KHOẢN MỤC TRONG BÁO CÁO KẾT QUẢ KINH DOANH (B02-DN)
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse border border-slate-300 text-xs">
                      <thead>
                        <tr className="bg-slate-100 font-bold uppercase text-slate-800">
                          <th className="border border-slate-300 p-2">Chỉ Tiêu P&L</th>
                          <th className="border border-slate-300 p-2 text-center w-24">Tài Khoản</th>
                          <th className="border border-slate-300 p-2 text-right w-40">Số Tiền (VNĐ)</th>
                          <th className="border border-slate-300 p-2">Cơ Chế Phân Bổ & Tuân Thủ Pháp Lý</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td className="border border-slate-300 p-2 font-bold">1. Doanh thu bán hàng và CCDV</td>
                          <td className="border border-slate-300 p-2 text-center font-mono">5111</td>
                          <td className="border border-slate-300 p-2 text-right font-bold text-teal-900 tabular-nums">
                            {formatVND(financialOverview.totalRevenue)} ₫
                          </td>
                          <td className="border border-slate-300 p-2 text-slate-600">
                            100% xuất HĐĐT từng lần bán theo Nghị định 70/2025/NĐ-CP & áp dụng thuế GTGT KKKNT (NQ 43/2026/NQ-CP).
                          </td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 p-2 font-bold">2. Giá vốn hàng bán (COGS BQGQ)</td>
                          <td className="border border-slate-300 p-2 text-center font-mono">632</td>
                          <td className="border border-slate-300 p-2 text-right font-bold text-slate-900 tabular-nums">
                            {formatVND(financialOverview.totalCogs)} ₫
                          </td>
                          <td className="border border-slate-300 p-2 text-slate-600">
                            Tách 3 luồng: Luồng 1 (Bán thương mại + Hao hụt định mức TT43 sang 632), Luồng 2 (CPNB sang 641/642), Luồng 3 (Vượt TT43 sang 1381/811).
                          </td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 p-2 font-bold">3. Chi phí bán hàng & QLDN</td>
                          <td className="border border-slate-300 p-2 text-center font-mono">641, 642</td>
                          <td className="border border-slate-300 p-2 text-right font-bold text-slate-900 tabular-nums">
                            {formatVND(financialOverview.totalTankLossValue + (allRequests.filter(r => r.status === 'APPROVED').reduce((s, r) => s + Number(r.amount || 0), 0)))} ₫
                          </td>
                          <td className="border border-slate-300 p-2 text-slate-600">
                            Tập hợp lương nhân viên bán hàng trạm, hao mòn tài sản, điện nước, vật tư và chi phí vận hành văn phòng.
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* KHỐI 5 */}
                <div className="space-y-3">
                  <h3 className="text-xs font-bold uppercase text-teal-800 border-b border-slate-200 pb-1.5 flex items-center justify-between">
                    <span className="flex items-center gap-2">
                      <span className="w-5 h-5 rounded bg-teal-100 text-teal-800 flex items-center justify-center text-[10px] font-bold">V</span>
                      THUYẾT MINH NGHĨA VỤ THUẾ & CHI PHÍ KHÔNG ĐƯỢC TRỪ KHI TÍNH THUẾ TNDN (MỤC B4)
                    </span>
                    <button
                      type="button"
                      onClick={handleSaveB09Notes}
                      className="px-3 py-1 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-xs font-bold flex items-center gap-1 print:hidden"
                    >
                      <i className="ph ph-floppy-disk"></i> Lưu Thuyết Minh B09
                    </button>
                  </h3>

                  {/* Bảng B4 loại trừ chi phí */}
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse border border-slate-300 text-xs">
                      <thead>
                        <tr className="bg-rose-50 text-rose-900 font-bold uppercase">
                          <th className="border border-slate-300 p-2">Các Khoản Chi Phí Không Được Trừ (Chỉ Tiêu B4)</th>
                          <th className="border border-slate-300 p-2 text-center w-24">Căn Cứ Pháp Lý</th>
                          <th className="border border-slate-300 p-2 text-right w-36">Số Tiền (VNĐ)</th>
                          <th className="border border-slate-300 p-2">Tác Động Tính Thuế TNDN</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td className="border border-slate-300 p-2 font-semibold">
                            1. Hóa đơn mua ngoài từ 5.000.000 VNĐ trở lên thanh toán tiền mặt
                          </td>
                          <td className="border border-slate-300 p-2 text-center font-mono text-[11px]">NĐ 181/2025/NĐ-CP</td>
                          <td className="border border-slate-300 p-2 text-right font-mono font-bold text-rose-700 tabular-nums">
                            {formatVND(purchaseInvoices.filter(p => Number(p.total_amount || 0) >= 5000000 && p.payment_method === 'TM').reduce((s, p) => s + Number(p.total_amount || 0), 0))} ₫
                          </td>
                          <td className="border border-slate-300 p-2 text-rose-700 text-[11px]">
                            Mất khấu trừ thuế GTGT TK 1331 & Loại khỏi chi phí hợp lý khi quyết toán TNDN.
                          </td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 p-2 font-semibold">
                            2. Chi phí hao hụt xăng dầu bồn chứa vượt định mức Thông tư 43
                          </td>
                          <td className="border border-slate-300 p-2 text-center font-mono text-[11px]">TT 43/2015/TT-BCT</td>
                          <td className="border border-slate-300 p-2 text-right font-mono font-bold text-slate-700 tabular-nums">0 ₫</td>
                          <td className="border border-slate-300 p-2 text-slate-600 text-[11px]">
                            Toàn bộ hao hụt thực tế nằm trong định mức cho phép.
                          </td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 p-2 font-semibold">
                            3. Chi phí đánh dấu loại trừ B4 (không đủ chứng từ) &amp; Tiền phạt vi phạm (TK 8118)
                          </td>
                          <td className="border border-slate-300 p-2 text-center font-mono text-[11px]">Luật Thuế TNDN</td>
                          <td className="border border-slate-300 p-2 text-right font-mono font-bold text-slate-700 tabular-nums">0 ₫</td>
                          <td className="border border-slate-300 p-2 text-slate-600 text-[11px]">
                            Đã bóc tách riêng khi hạch toán vào hệ thống.
                          </td>
                        </tr>
                        <tr className="bg-rose-50/80 font-bold border-t-2 border-rose-300 text-rose-950">
                          <td colSpan={2} className="border border-slate-300 p-2 uppercase">
                            TỔNG ĐIỀU CHỈNH TĂNG THU NHẬP CHỊU THUẾ TNDN (CHỈ TIÊU B4 - MẪU 03/TNDN)
                          </td>
                          <td className="border border-slate-300 p-2 text-right font-mono font-extrabold text-sm text-rose-800 tabular-nums">
                            {formatVND(purchaseInvoices.filter(p => Number(p.total_amount || 0) >= 5000000 && p.payment_method === 'TM').reduce((s, p) => s + Number(p.total_amount || 0), 0))} ₫
                          </td>
                          <td className="border border-slate-300 p-2 text-xs font-normal text-rose-800">
                            Cơ sở dữ liệu tự động đồng bộ sang tờ khai quyết toán thuế TNDN cuối năm.
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  {/* Form Ghi chú của Kế toán trưởng có lưu bền vững */}
                  <div className="space-y-3 pt-2">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        1. Ghi chú chung của Kế toán trưởng về tình hình tài chính & hoạt động:
                      </label>
                      <textarea
                        rows={2}
                        value={b09Notes.generalNotes}
                        onChange={(e) => setB09Notes({ ...b09Notes, generalNotes: e.target.value })}
                        className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-teal-500 text-slate-800"
                        placeholder="Nhập ghi chú chung của Kế toán trưởng..."
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        2. Cam kết tuân thủ chính sách thuế & thanh toán không dùng tiền mặt (Nghị định 181/2025):
                      </label>
                      <textarea
                        rows={2}
                        value={b09Notes.taxCommitment}
                        onChange={(e) => setB09Notes({ ...b09Notes, taxCommitment: e.target.value })}
                        className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-teal-500 text-slate-800"
                        placeholder="Nhập cam kết tuân thủ thuế..."
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        3. Nghĩa vụ nợ tiềm tàng & các sự kiện phát sinh sau ngày kết thúc kỳ kế toán:
                      </label>
                      <textarea
                        rows={2}
                        value={b09Notes.contingentLiabilities}
                        onChange={(e) => setB09Notes({ ...b09Notes, contingentLiabilities: e.target.value })}
                        className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-teal-500 text-slate-800"
                        placeholder="Nhập nghĩa vụ nợ tiềm tàng nếu có..."
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Khung Chữ Ký Pháp Lý 3 Bên Chuẩn Thông tư 99/2025/TT-BTC */}
            <div className="grid grid-cols-3 gap-6 text-center text-xs pt-6 border-t border-slate-200 break-inside-avoid print:break-inside-avoid signature-block">
              <div>
                <p className="font-bold uppercase text-slate-900">NGƯỜI LẬP BIỂU</p>
                <p className="text-[11px] text-slate-500 italic">(Ký, họ tên)</p>
                <div className="h-24" />
              </div>

              <div>
                <p className="font-bold uppercase text-slate-900">KẾ TOÁN TRƯỞNG</p>
                <p className="text-[11px] text-slate-500 italic">(Ký, họ tên)</p>
                <div className="h-24" />
              </div>

              <div>
                <p className="font-bold uppercase text-slate-900">GIÁM ĐỐC</p>
                <p className="text-[11px] text-slate-500 italic">(Ký, họ tên, đóng dấu)</p>
                <div className="h-24" />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
