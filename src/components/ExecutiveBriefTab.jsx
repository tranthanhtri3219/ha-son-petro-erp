import React, { useState, useMemo } from 'react';
import { useData } from '../contexts/DataContext';
import {
  computeAccountBalance,
  computePartnerBalances,
  getMonthDateRange,
  isPostedJournalEntry,
  normalizeDateStr,
} from '../utils/periodBalanceEngine';
import { getCurrentMonthVN, formatDateVN, getTodayVN } from '../utils/vnDate';
import PrintCompanyHeader from './PrintCompanyHeader';

const formatVnd = (n) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')} ₫`;
const formatLiters = (n) =>
  Number(n || 0).toLocaleString('vi-VN', { minimumFractionDigits: 0, maximumFractionDigits: 1 });

function getQuarterDateRange(year, quarter) {
  const q = Number(quarter || 1);
  const startMonth = (q - 1) * 3 + 1;
  const endMonth = q * 3;
  const lastDay = new Date(Number(year), endMonth, 0).getDate();
  return {
    fromDate: `${year}-${String(startMonth).padStart(2, '0')}-01`,
    toDate: `${year}-${String(endMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
    label: `Quý ${q}/${year}`,
  };
}

function getYearDateRange(year) {
  return {
    fromDate: `${year}-01-01`,
    toDate: `${year}-12-31`,
    label: `Cả năm ${year}`,
  };
}

function isRetailPartnerKey(val) {
  const s = String(val || '').trim().toUpperCase();
  return s === 'KHACH_LE' || s === 'KH-LE' || s === 'KH_LE';
}

export default function ExecutiveBriefTab() {
  const {
    stations = [],
    allJournalEntries = [],
    openingBalances,
    partners = [],
    salesInvoices = [],
    shiftLogs = [],
    tankLogs = [],
    systemConfig,
  } = useData();

  const currentMonth = getCurrentMonthVN();
  const currentYear = currentMonth.slice(0, 4);
  const currentQuarter = Math.ceil(Number(currentMonth.slice(5, 7) || 1) / 3);

  const [periodMode, setPeriodMode] = useState('MONTH'); // MONTH | QUARTER | YEAR
  const [selectedMonth, setSelectedMonth] = useState(currentMonth);
  const [selectedYear, setSelectedYear] = useState(currentYear);
  const [selectedQuarter, setSelectedQuarter] = useState(currentQuarter);

  const dateRange = useMemo(() => {
    if (periodMode === 'QUARTER') {
      return getQuarterDateRange(selectedYear, selectedQuarter);
    }
    if (periodMode === 'YEAR') {
      return getYearDateRange(selectedYear);
    }
    const r = getMonthDateRange(selectedMonth);
    const [y, m] = String(selectedMonth || currentMonth).split('-');
    return { ...r, label: `Tháng ${m}/${y}` };
  }, [periodMode, selectedMonth, selectedYear, selectedQuarter, currentMonth]);

  const postedEntries = useMemo(
    () => (Array.isArray(allJournalEntries) ? allJournalEntries.filter(isPostedJournalEntry) : []),
    [allJournalEntries]
  );

  // 1. CHI TIẾT TỪNG TÀI KHOẢN NGÂN HÀNG (1121*) + TIẾT KIỆM (1281) + TIỀN MẶT SỔ THUẾ (1111)
  const treasurySnapshot = useMemo(() => {
    const configured = Array.isArray(systemConfig?.bankingAndCredit?.bankAccounts)
      ? systemConfig.bankingAndCredit.bankAccounts
      : [];

    const codeSet = new Map();
    configured.forEach((b) => {
      const code = String(b.account_code || b.code || '').trim();
      if (!code) return;
      codeSet.set(code, {
        code,
        label: b.bank_name || b.name || code,
        accountNumber: b.account_number || b.accountNumber || '',
      });
    });

    // Bổ sung bất kỳ TK con 1121-* nào xuất hiện trong openingBalances hoặc bút toán đã ghi sổ
    const openAccs = Array.isArray(openingBalances?.accounts) ? openingBalances.accounts : [];
    openAccs.forEach((a) => {
      const code = String(a.account_code || '').trim();
      if (code.startsWith('1121-') && !codeSet.has(code)) {
        codeSet.set(code, { code, label: a.account_name || code, accountNumber: '' });
      }
    });
    postedEntries.forEach((je) => {
      [je.debit_account, je.credit_account].forEach((raw) => {
        const code = String(raw || '').trim();
        if (code.startsWith('1121-') && !codeSet.has(code)) {
          codeSet.set(code, { code, label: code, accountNumber: '' });
        }
      });
    });

    const bankRows = Array.from(codeSet.values()).map((b) => {
      const bal = computeAccountBalance(
        b.code,
        dateRange.fromDate,
        dateRange.toDate,
        openingBalances,
        postedEntries
      );
      return {
        ...b,
        openNet: Number(bal.openDebit || 0) - Number(bal.openCredit || 0),
        periodIn: Number(bal.periodDebit || 0),
        periodOut: Number(bal.periodCredit || 0),
        closeNet: Number(bal.closeDebit || 0) - Number(bal.closeCredit || 0),
      };
    });

    // Kiểm tra phần 1121 chung (không gắn hậu tố) nếu có
    const total1121 = computeAccountBalance(
      '1121',
      dateRange.fromDate,
      dateRange.toDate,
      openingBalances,
      postedEntries
    );
    const total1121Close = Number(total1121.closeDebit || 0) - Number(total1121.closeCredit || 0);
    const sumSubBanksClose = bankRows.reduce((s, r) => s + r.closeNet, 0);
    const unallocated1121Close = Math.round(total1121Close - sumSubBanksClose);

    if (Math.abs(unallocated1121Close) > 0) {
      bankRows.push({
        code: '1121',
        label: 'Tiền gửi NH chưa tách TK chi tiết (1121 chung)',
        accountNumber: '',
        openNet:
          Number(total1121.openDebit || 0) -
          Number(total1121.openCredit || 0) -
          bankRows.reduce((s, r) => s + r.openNet, 0),
        periodIn:
          Number(total1121.periodDebit || 0) - bankRows.reduce((s, r) => s + r.periodIn, 0),
        periodOut:
          Number(total1121.periodCredit || 0) - bankRows.reduce((s, r) => s + r.periodOut, 0),
        closeNet: unallocated1121Close,
      });
    }

    const savings1281 = computeAccountBalance(
      '1281',
      dateRange.fromDate,
      dateRange.toDate,
      openingBalances,
      postedEntries
    );
    const savingsClose = Number(savings1281.closeDebit || 0) - Number(savings1281.closeCredit || 0);

    const cash1111 = computeAccountBalance(
      '1111',
      dateRange.fromDate,
      dateRange.toDate,
      openingBalances,
      postedEntries
    );
    const cash1111Open = Number(cash1111.openDebit || 0) - Number(cash1111.openCredit || 0);
    const cash1111Close = Number(cash1111.closeDebit || 0) - Number(cash1111.closeCredit || 0);

    const bal113 = computeAccountBalance(
      '113',
      dateRange.fromDate,
      dateRange.toDate,
      openingBalances,
      postedEntries
    );

    const bal156 = computeAccountBalance(
      '156',
      dateRange.fromDate,
      dateRange.toDate,
      openingBalances,
      postedEntries
    );
    const bal341 = computeAccountBalance(
      '341',
      dateRange.fromDate,
      dateRange.toDate,
      openingBalances,
      postedEntries
    );

    return {
      bankRows,
      totalBankClose: total1121Close,
      savingsClose,
      savingsPeriodIn: Number(savings1281.periodDebit || 0),
      savingsPeriodOut: Number(savings1281.periodCredit || 0),
      totalRealLiquidCash: total1121Close + savingsClose,
      cash1111Open,
      cash1111PeriodIn: Number(cash1111.periodDebit || 0),
      cash1111PeriodOut: Number(cash1111.periodCredit || 0),
      cash1111Close,
      inTransit113: {
        periodDebit: Number(bal113.periodDebit || 0),
        periodCredit: Number(bal113.periodCredit || 0),
        closeNet: Number(bal113.closeDebit || 0) - Number(bal113.closeCredit || 0),
      },
      inventory156Close: Number(bal156.closeDebit || 0) - Number(bal156.closeCredit || 0),
      bankLoan341Close: Number(bal341.closeCredit || 0) - Number(bal341.closeDebit || 0),
    };
  }, [systemConfig, openingBalances, postedEntries, dateRange]);

  // 2. PHÂN TÍCH TIỀN VÀO / TIỀN CHI THỰC TẾ TRONG KỲ (LOẠI TRỪ LUÂN CHUYỂN NỘI BỘ 113 / 1121<->1121)
  const cashFlowBreakdown = useMemo(() => {
    const inflow = {
      retailAndPos: 0,
      b2bReceivable: 0,
      stationCashDeposit: 0,
      loanDisbursement: 0,
      interestAndOther: 0,
    };
    const outflow = {
      supplierPayment: 0,
      payrollAndInsurance: 0,
      operatingExpenses: 0,
      loanPrincipal: 0,
      loanInterest: 0,
      taxAndOther: 0,
    };

    postedEntries.forEach((je) => {
      const eDate = normalizeDateStr(je.entry_date || je.date);
      if (eDate < dateRange.fromDate || eDate > dateRange.toDate) return;

      const dAcc = String(je.debit_account || '').trim();
      const cAcc = String(je.credit_account || '').trim();
      const amt = Math.max(0, Math.round(Number(je.amount || 0)));
      if (!amt) return;

      const isDr112 = dAcc.startsWith('1121') || dAcc === '112';
      const isCr112 = cAcc.startsWith('1121') || cAcc === '112';
      const isDr111 = dAcc.startsWith('1111') || dAcc === '111';
      const isCr111 = cAcc.startsWith('1111') || cAcc === '111';
      const isDr113 = dAcc.startsWith('113');
      const isCr113 = cAcc.startsWith('113');

      // Bỏ qua chuyển khoản nội bộ 1121 <-> 1121 hoặc qua TK trung gian 113
      if ((isDr112 && isCr112) || (isDr112 && isCr113) || (isDr113 && isCr112)) {
        return;
      }

      // Nộp tiền mặt từ trạm/quỹ vào NH
      if (isDr112 && isCr111) {
        inflow.stationCashDeposit += amt;
        return;
      }
      // Rút tiền mặt từ NH về quỹ (không tính chi tiêu bên ngoài)
      if (isDr111 && isCr112) {
        return;
      }

      // TIỀN VÀO (Ngân hàng hoặc Tiền mặt)
      if (isDr112 || isDr111) {
        if (cAcc.startsWith('131')) {
          const pKey = je.partner_credit_id || je.partner_id || je.partner_code || '';
          if (isRetailPartnerKey(pKey)) {
            inflow.retailAndPos += amt;
          } else {
            inflow.b2bReceivable += amt;
          }
        } else if (cAcc.startsWith('511') || cAcc.startsWith('33311')) {
          inflow.retailAndPos += amt;
        } else if (cAcc.startsWith('341')) {
          inflow.loanDisbursement += amt;
        } else {
          inflow.interestAndOther += amt;
        }
        return;
      }

      // TIỀN CHI RA (Ngân hàng hoặc Tiền mặt)
      if (isCr112 || isCr111) {
        if (dAcc.startsWith('331') || dAcc.startsWith('156')) {
          outflow.supplierPayment += amt;
        } else if (dAcc.startsWith('334') || dAcc.startsWith('338')) {
          outflow.payrollAndInsurance += amt;
        } else if (
          dAcc.startsWith('641') ||
          dAcc.startsWith('642') ||
          dAcc.startsWith('242') ||
          dAcc.startsWith('141') ||
          dAcc.startsWith('153')
        ) {
          outflow.operatingExpenses += amt;
        } else if (dAcc.startsWith('341')) {
          outflow.loanPrincipal += amt;
        } else if (dAcc.startsWith('635')) {
          outflow.loanInterest += amt;
        } else {
          outflow.taxAndOther += amt;
        }
      }
    });

    const totalIn =
      inflow.retailAndPos +
      inflow.b2bReceivable +
      inflow.stationCashDeposit +
      inflow.loanDisbursement +
      inflow.interestAndOther;
    const totalOut =
      outflow.supplierPayment +
      outflow.payrollAndInsurance +
      outflow.operatingExpenses +
      outflow.loanPrincipal +
      outflow.loanInterest +
      outflow.taxAndOther;

    return { inflow, outflow, totalIn, totalOut, netCashFlow: totalIn - totalOut };
  }, [postedEntries, dateRange]);

  // 3. DOANH THU, SẢN LƯỢNG & NỘP TIỀN THEO TỪNG CỬA HÀNG (HSP-CH22 vs HSP-CH18)
  const stationRows = useMemo(() => {
    const safeStations = Array.isArray(stations) ? stations : [];
    return safeStations.map((st) => {
      const code = String(st.station_code || '').trim().toUpperCase();
      const shortCashSuffix = code.replace(/^HSP-/, ''); // CH22, CH18
      const cashAccPrefix = shortCashSuffix ? `1111-${shortCashSuffix}` : '';

      let revExVat = 0;
      let vatOut = 0;
      let cashInAtStation = 0;
      let cashDepositedOut = 0;

      postedEntries.forEach((je) => {
        const eDate = normalizeDateStr(je.entry_date || je.date);
        if (eDate < dateRange.fromDate || eDate > dateRange.toDate) return;

        const jeStation = String(je.station_code || '').trim().toUpperCase();
        const dAcc = String(je.debit_account || '').trim();
        const cAcc = String(je.credit_account || '').trim();
        const amt = Math.max(0, Math.round(Number(je.amount || 0)));

        if (jeStation === code) {
          if (cAcc.startsWith('511')) revExVat += amt;
          if (dAcc.startsWith('511')) revExVat -= amt;
          if (cAcc.startsWith('33311')) vatOut += amt;
          if (dAcc.startsWith('33311')) vatOut -= amt;
        }

        if (cashAccPrefix && dAcc.toUpperCase() === cashAccPrefix) {
          cashInAtStation += amt;
        }
        if (cashAccPrefix && cAcc.toUpperCase() === cashAccPrefix) {
          cashDepositedOut += amt;
        }
      });

      const periodSalesInv = (Array.isArray(salesInvoices) ? salesInvoices : []).filter((inv) => {
        const d = normalizeDateStr(inv.invoice_date || inv.date);
        if (d < dateRange.fromDate || d > dateRange.toDate) return false;
        const stCode = String(inv.station_code || '').trim().toUpperCase();
        return stCode === code || String(inv.station_id || '') === String(st.id || '');
      });

      const periodTanks = (Array.isArray(tankLogs) ? tankLogs : []).filter((t) => {
        const d = normalizeDateStr(t.log_date || t.measured_at || t.created_at);
        if (d && (d < dateRange.fromDate || d > dateRange.toDate)) return false;
        return String(t.station_id || '') === String(st.id || '');
      });
      const tankLitersSold = periodTanks.reduce((s, t) => s + Number(t.egas_sold_liters || 0), 0);

      // Đối chiếu sản lượng thực tế trụ bơm M16 vs sản lượng đã xuất HĐĐT trong kỳ (phát hiện hóa đơn tồn đọng)
      const periodM16Liters = (Array.isArray(shiftLogs) ? shiftLogs : [])
        .filter((sh) => {
          if (!sh) return false;
          const d = normalizeDateStr(sh.shift_date || sh.date);
          if (d < dateRange.fromDate || d > dateRange.toDate) return false;
          const sCode = String(sh.station_code || '').trim().toUpperCase();
          return sCode === code || String(sh.station_id || '') === String(st.id || '');
        })
        .reduce((sum, sh) => {
          const rds = Array.isArray(sh.nozzle_readings) ? sh.nozzle_readings : [];
          return (
            sum +
            rds
              .filter((r) => !r.is_internal)
              .reduce((rs, r) => rs + Number(r.sold_liters || 0), 0)
          );
        }, 0);

      const periodInvoiceLiters = periodSalesInv.reduce((sum, inv) => {
        const items = Array.isArray(inv.items) ? inv.items : [];
        if (items.length > 0) {
          return sum + items.reduce((is, it) => is + Number(it.quantity ?? it.qty ?? 0), 0);
        }
        return sum + Number(inv.total_liters ?? inv.quantity ?? 0);
      }, 0);

      const litersSold = periodInvoiceLiters > 0 ? periodInvoiceLiters : tankLitersSold;
      const uninvoicedM16Gap = Number((periodM16Liters - periodInvoiceLiters).toFixed(1));

      return {
        id: st.id,
        station_code: st.station_code,
        station_name: st.station_name,
        revExVat: Math.max(0, revExVat),
        vatOut: Math.max(0, vatOut),
        totalSalesWithVat: Math.max(0, revExVat + vatOut),
        invoiceCount: periodSalesInv.length,
        litersSold,
        periodM16Liters: Number(periodM16Liters.toFixed(1)),
        uninvoicedM16Gap,
        cashInAtStation,
        cashDepositedOut,
      };
    });
  }, [stations, postedEntries, salesInvoices, shiftLogs, tankLogs, dateRange]);

  const stationTotals = useMemo(
    () =>
      stationRows.reduce(
        (acc, r) => ({
          revExVat: acc.revExVat + r.revExVat,
          vatOut: acc.vatOut + r.vatOut,
          totalSalesWithVat: acc.totalSalesWithVat + r.totalSalesWithVat,
          invoiceCount: acc.invoiceCount + r.invoiceCount,
          litersSold: acc.litersSold + r.litersSold,
          cashInAtStation: acc.cashInAtStation + r.cashInAtStation,
          cashDepositedOut: acc.cashDepositedOut + r.cashDepositedOut,
        }),
        {
          revExVat: 0,
          vatOut: 0,
          totalSalesWithVat: 0,
          invoiceCount: 0,
          litersSold: 0,
          cashInAtStation: 0,
          cashDepositedOut: 0,
        }
      ),
    [stationRows]
  );

  // 4. CÔNG NỢ 131 (B2B vs KHACH_LE) & 331 (NCC)
  const debtSummary = useMemo(() => {
    const arRows = computePartnerBalances(
      '131',
      dateRange.fromDate,
      dateRange.toDate,
      openingBalances,
      postedEntries,
      partners
    );
    const apRows = computePartnerBalances(
      '331',
      dateRange.fromDate,
      dateRange.toDate,
      openingBalances,
      postedEntries,
      partners
    );

    let retail131Balance = 0;
    let b2bReceivableTotal = 0;
    const b2bDebtors = [];

    (Array.isArray(arRows) ? arRows : []).forEach((r) => {
      const closeDebit = Number(r.closeDebit || 0);
      const closeCredit = Number(r.closeCredit || 0);
      const net = closeDebit - closeCredit;
      if (isRetailPartnerKey(r.partner_code || r.partner_id)) {
        retail131Balance += net;
      } else {
        if (closeDebit > 0) {
          b2bReceivableTotal += closeDebit;
          b2bDebtors.push({
            code: r.partner_code || r.partner_id,
            name: r.partner_name || r.partner_code || 'Khách hàng B2B',
            amount: closeDebit,
          });
        }
      }
    });

    b2bDebtors.sort((a, b) => b.amount - a.amount);

    let supplierPayableTotal = 0;
    let supplierPrepaidTotal = 0;
    const supplierRows = [];

    (Array.isArray(apRows) ? apRows : []).forEach((r) => {
      const closeCredit = Number(r.closeCredit || 0);
      const closeDebit = Number(r.closeDebit || 0);
      if (closeCredit > 0) supplierPayableTotal += closeCredit;
      if (closeDebit > 0) supplierPrepaidTotal += closeDebit;
      if (closeCredit > 0 || closeDebit > 0) {
        supplierRows.push({
          code: r.partner_code || r.partner_id,
          name: r.partner_name || r.partner_code || 'Nhà cung cấp',
          payable: closeCredit,
          prepaidOrExcess: closeDebit,
        });
      }
    });

    supplierRows.sort((a, b) => Math.max(b.payable, b.prepaidOrExcess) - Math.max(a.payable, a.prepaidOrExcess));

    return {
      retail131Balance,
      b2bReceivableTotal,
      topDebtors: b2bDebtors.slice(0, 5),
      supplierPayableTotal,
      supplierPrepaidTotal,
      topSuppliers: supplierRows.slice(0, 5),
    };
  }, [dateRange, openingBalances, postedEntries, partners]);

  return (
    <div className="space-y-5">
      {/* Thanh điều khiển kỳ báo cáo & nút In A4 (ẩn khi in) */}
      <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <div className="bg-slate-100/80 p-1 rounded-xl inline-flex">
            {[
              { id: 'MONTH', label: 'Theo Tháng' },
              { id: 'QUARTER', label: 'Theo Quý' },
              { id: 'YEAR', label: 'Cả Năm' },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setPeriodMode(m.id)}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  periodMode === m.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {periodMode === 'MONTH' && (
            <input
              type="month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-800 bg-white"
            />
          )}

          {periodMode === 'QUARTER' && (
            <div className="flex items-center gap-1.5">
              <select
                value={selectedQuarter}
                onChange={(e) => setSelectedQuarter(Number(e.target.value))}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-800 bg-white"
              >
                {[1, 2, 3, 4].map((q) => (
                  <option key={q} value={q}>
                    Quý {q}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={2020}
                max={2035}
                value={selectedYear}
                onChange={(e) => setSelectedYear(e.target.value)}
                className="w-20 px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-800 bg-white tabular-nums"
              />
            </div>
          )}

          {periodMode === 'YEAR' && (
            <input
              type="number"
              min={2020}
              max={2035}
              value={selectedYear}
              onChange={(e) => setSelectedYear(e.target.value)}
              className="w-24 px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-800 bg-white tabular-nums"
            />
          )}

          <span className="text-xs text-slate-400">
            ({formatDateVN(dateRange.fromDate)} → {formatDateVN(dateRange.toDate)})
          </span>
        </div>

        <button
          type="button"
          onClick={() => window.print()}
          className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 transition inline-flex items-center gap-1.5 cursor-pointer"
        >
          <i className="ph ph-printer text-sm"></i>
          <span>In Báo Cáo A4 / Xuất PDF</span>
        </button>
      </div>

      {/* KHUNG BÁO CÁO CHÍNH (Gắn #printable-tt99-report để in A4 chuẩn mực, không bị trang trắng) */}
      <div
        id="printable-tt99-report"
        className="space-y-5 print:space-y-3 print:bg-white print:text-black print:font-serif"
      >
        {/* Header pháp nhân chỉ hiện khi In A4 */}
        <div className="hidden print:block">
          <PrintCompanyHeader
            voucherCode="BC-QT01-HSP"
            legalRef="Báo cáo Tổng hợp Điều hành Ban Giám Đốc"
            dateStr={`Ngày in: ${formatDateVN(getTodayVN())}`}
          />
          <div className="text-center mt-3 mb-2">
            <h1 className="text-base font-bold uppercase text-black">
              BÁO CÁO TỔNG HỢP TÀI CHÍNH & DÒNG TIỀN CHO BAN GIÁM ĐỐC
            </h1>
            <p className="text-xs italic text-black mt-0.5">
              Kỳ báo cáo: {dateRange.label} ({formatDateVN(dateRange.fromDate)} –{' '}
              {formatDateVN(dateRange.toDate)}) • Đơn vị tính: VNĐ
            </p>
          </div>
        </div>

        {/* HÀNG 1: 4 CHỈ SỐ CHÍNH CHO SẾP */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 print:grid-cols-4 print:gap-2">
          <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 print:rounded-none print:border print:border-slate-300 print:p-2.5 print:shadow-none">
            <p className="text-xs font-medium text-slate-500">Tiền Thật (Ngân hàng + Tiết kiệm)</p>
            <p className="text-2xl font-bold text-emerald-700 tabular-nums mt-1.5 print:text-base print:text-black">
              {formatVnd(treasurySnapshot.totalRealLiquidCash)}
            </p>
            <p className="text-[11px] text-slate-400 mt-1 tabular-nums">
              NH 1121: {formatVnd(treasurySnapshot.totalBankClose)} • TK 1281:{' '}
              {formatVnd(treasurySnapshot.savingsClose)}
            </p>
          </div>

          <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 print:rounded-none print:border print:border-slate-300 print:p-2.5 print:shadow-none">
            <p className="text-xs font-medium text-slate-500">Doanh Thu Bán Ra ({dateRange.label})</p>
            <p className="text-2xl font-bold text-slate-900 tabular-nums mt-1.5 print:text-base">
              {formatVnd(stationTotals.totalSalesWithVat)}
            </p>
            <p className="text-[11px] text-slate-400 mt-1 tabular-nums">
              Chưa VAT: {formatVnd(stationTotals.revExVat)} • {stationTotals.invoiceCount} HĐ
            </p>
          </div>

          <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 print:rounded-none print:border print:border-slate-300 print:p-2.5 print:shadow-none">
            <p className="text-xs font-medium text-slate-500">Phải Thu Khách Hàng (TK 131)</p>
            <p className="text-2xl font-bold text-slate-900 tabular-nums mt-1.5 print:text-base">
              {formatVnd(debtSummary.b2bReceivableTotal + Math.max(0, debtSummary.retail131Balance))}
            </p>
            <p className="text-[11px] text-slate-400 mt-1 tabular-nums">
              B2B: {formatVnd(debtSummary.b2bReceivableTotal)} • KH lẻ chưa chốt:{' '}
              {formatVnd(debtSummary.retail131Balance)}
            </p>
          </div>

          <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 print:rounded-none print:border print:border-slate-300 print:p-2.5 print:shadow-none">
            <p className="text-xs font-medium text-slate-500">Tồn Kho (156) & Dư Nợ Vay (341)</p>
            <p className="text-2xl font-bold text-slate-900 tabular-nums mt-1.5 print:text-base">
              {formatVnd(treasurySnapshot.inventory156Close)}
            </p>
            <p className="text-[11px] text-slate-400 mt-1 tabular-nums">
              Dư nợ vay NH (341): {formatVnd(treasurySnapshot.bankLoan341Close)}
            </p>
          </div>
        </div>

        {/* KHỐI 1: SỐ DƯ TỪNG TÀI KHOẢN NGÂN HÀNG + TIẾT KIỆM (TÁCH RIÊNG TIỀN MẶT SỔ THUẾ) */}
        <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 space-y-3.5 print:rounded-none print:border print:border-slate-300 print:p-3 print:shadow-none break-inside-avoid">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900">
              1. Số Dư Tiền Thực Tế Theo Tài Khoản Ngân Hàng & Tiết Kiệm
            </h3>
            <span className="text-[11px] font-medium text-slate-500">
              Số dư chốt đến {formatDateVN(dateRange.toDate)}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-slate-400 border-b border-slate-100 print:text-black print:border-black">
                  <th className="text-left font-medium pb-2 pr-3">Tài khoản</th>
                  <th className="text-right font-medium pb-2 px-3">Đầu kỳ</th>
                  <th className="text-right font-medium pb-2 px-3">Thu vào trong kỳ</th>
                  <th className="text-right font-medium pb-2 px-3">Chi ra trong kỳ</th>
                  <th className="text-right font-medium pb-2 pl-3">Số dư cuối kỳ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 print:divide-slate-300">
                {treasurySnapshot.bankRows.map((row) => (
                  <tr key={row.code} className="break-inside-avoid">
                    <td className="py-2 pr-3">
                      <span className="font-semibold text-slate-800">{row.code}</span>
                      <span className="text-slate-500 ml-1.5">
                        — {row.label}
                        {row.accountNumber ? ` (${row.accountNumber})` : ''}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums text-slate-600">
                      {formatVnd(row.openNet)}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums text-emerald-700">
                      +{formatVnd(row.periodIn)}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums text-rose-600">
                      -{formatVnd(row.periodOut)}
                    </td>
                    <td className="py-2 pl-3 text-right tabular-nums font-bold text-slate-900">
                      {formatVnd(row.closeNet)}
                    </td>
                  </tr>
                ))}
                <tr className="bg-slate-50/70 break-inside-avoid">
                  <td className="py-2 pr-3 font-semibold text-slate-800">
                    1281 — Tiền gửi tiết kiệm có kỳ hạn
                  </td>
                  <td className="py-2 px-3 text-right tabular-nums text-slate-600">
                    {formatVnd(
                      treasurySnapshot.savingsClose -
                        treasurySnapshot.savingsPeriodIn +
                        treasurySnapshot.savingsPeriodOut
                    )}
                  </td>
                  <td className="py-2 px-3 text-right tabular-nums text-emerald-700">
                    +{formatVnd(treasurySnapshot.savingsPeriodIn)}
                  </td>
                  <td className="py-2 px-3 text-right tabular-nums text-rose-600">
                    -{formatVnd(treasurySnapshot.savingsPeriodOut)}
                  </td>
                  <td className="py-2 pl-3 text-right tabular-nums font-bold text-slate-900">
                    {formatVnd(treasurySnapshot.savingsClose)}
                  </td>
                </tr>
                <tr className="border-t-2 border-slate-200 font-bold break-inside-avoid">
                  <td className="py-2.5 pr-3 text-slate-900">
                    TỔNG TIỀN THẬT (NGÂN HÀNG 1121 + TIẾT KIỆM 1281)
                  </td>
                  <td colSpan={3} className="py-2.5 px-3 text-right text-slate-500 text-[11px]">
                    Khả dụng thực tế tại hệ thống ngân hàng
                  </td>
                  <td className="py-2.5 pl-3 text-right tabular-nums text-sm text-emerald-700 print:text-black">
                    {formatVnd(treasurySnapshot.totalRealLiquidCash)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Dòng tham chiếu tách riêng Tiền mặt trên sổ thuế 1111 */}
          <div className="rounded-xl bg-slate-50 border border-slate-200/70 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="text-slate-600">
              <span className="font-semibold text-slate-800">Tham chiếu Tiền mặt trên Sổ Kế Toán Thuế (TK 1111):</span>{' '}
              Tách biệt khỏi Tiền thật NH để không nhầm với quỹ tiền mặt ảo sổ thuế đầu kỳ.
            </div>
            <div className="font-bold text-slate-800 tabular-nums">
              Cuối kỳ 1111: {formatVnd(treasurySnapshot.cash1111Close)}
              <span className="text-[11px] font-normal text-slate-500 ml-2">
                (Trong kỳ +{formatVnd(treasurySnapshot.cash1111PeriodIn)} / −
                {formatVnd(treasurySnapshot.cash1111PeriodOut)})
              </span>
            </div>
          </div>
        </div>

        {/* KHỐI 2: TỔNG TIỀN VÀO & TIỀN CHI TRONG KỲ + LUÂN CHUYỂN NỘI BỘ TK 113 */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 print:grid-cols-2 print:gap-3 break-inside-avoid">
          <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 space-y-3 print:rounded-none print:border print:border-slate-300 print:p-3 print:shadow-none">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">2A. Tiền Vào Trong Kỳ</h3>
              <span className="text-sm font-bold text-emerald-700 tabular-nums print:text-black">
                +{formatVnd(cashFlowBreakdown.totalIn)}
              </span>
            </div>
            <div className="divide-y divide-slate-100 text-xs">
              {[
                ['Thu bán lẻ / QR / POS (131 KHACH_LE & 5111)', cashFlowBreakdown.inflow.retailAndPos],
                ['Thu công nợ khách hàng B2B (131)', cashFlowBreakdown.inflow.b2bReceivable],
                ['Nộp tiền mặt từ trạm vào Ngân hàng', cashFlowBreakdown.inflow.stationCashDeposit],
                ['Tiền vay NH giải ngân nhận về (341)', cashFlowBreakdown.inflow.loanDisbursement],
                ['Lãi tiền gửi & Thu khác (515 / 711)', cashFlowBreakdown.inflow.interestAndOther],
              ].map(([label, val]) => (
                <div key={label} className="py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-600">{label}</span>
                  <span className="font-semibold text-slate-800 tabular-nums">{formatVnd(val)}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 space-y-3 print:rounded-none print:border print:border-slate-300 print:p-3 print:shadow-none">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">2B. Tiền Chi Ra Trong Kỳ</h3>
              <span className="text-sm font-bold text-rose-600 tabular-nums print:text-black">
                -{formatVnd(cashFlowBreakdown.totalOut)}
              </span>
            </div>
            <div className="divide-y divide-slate-100 text-xs">
              {[
                ['Chi trả NCC xăng dầu & dịch vụ (331 / 156)', cashFlowBreakdown.outflow.supplierPayment],
                ['Chi lương nhân viên & BHXH (334 / 338)', cashFlowBreakdown.outflow.payrollAndInsurance],
                ['Chi phí vận hành, điện nước, tạm ứng (641/642/141)', cashFlowBreakdown.outflow.operatingExpenses],
                ['Trả nợ gốc vay ngân hàng (341)', cashFlowBreakdown.outflow.loanPrincipal],
                ['Trả lãi vay ngân hàng (635)', cashFlowBreakdown.outflow.loanInterest],
                ['Nộp thuế & Chi khác (333 / khác)', cashFlowBreakdown.outflow.taxAndOther],
              ].map(([label, val]) => (
                <div key={label} className="py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-600">{label}</span>
                  <span className="font-semibold text-slate-800 tabular-nums">{formatVnd(val)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Trạng thái Luân chuyển nội bộ TK 113 */}
        <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs print:rounded-none print:border print:border-slate-300 print:shadow-none">
          <div className="flex items-center gap-2">
            <span className="font-bold text-slate-800">
              Kiểm soát Luân chuyển Tiền Nội bộ giữa các Ngân hàng (TK 113):
            </span>
            <span className="text-slate-500 tabular-nums">
              Đi ra (Nợ 113): {formatVnd(treasurySnapshot.inTransit113.periodDebit)} • Nhận về (Có 113):{' '}
              {formatVnd(treasurySnapshot.inTransit113.periodCredit)}
            </span>
          </div>
          <span
            className={`px-2.5 py-0.5 rounded-full font-semibold tabular-nums ${
              treasurySnapshot.inTransit113.closeNet === 0
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-amber-50 text-amber-700'
            }`}
          >
            {treasurySnapshot.inTransit113.closeNet === 0
              ? 'Cân khớp 0 ₫'
              : `Còn treo TK 113: ${formatVnd(treasurySnapshot.inTransit113.closeNet)}`}
          </span>
        </div>

        {/* KHỐI 3: DOANH THU, SẢN LƯỢNG & TIỀN NỘP THEO TỪNG CỬA HÀNG */}
        <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 space-y-3 print:rounded-none print:border print:border-slate-300 print:p-3 print:shadow-none break-inside-avoid">
          <h3 className="text-sm font-bold text-slate-900">
            3. Doanh Thu, Sản Lượng & Nộp Tiền Theo Từng Cửa Hàng ({dateRange.label})
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-slate-400 border-b border-slate-100 print:text-black print:border-black">
                  <th className="text-left font-medium pb-2 pr-3">Cửa hàng</th>
                  <th className="text-right font-medium pb-2 px-2">Số HĐ bán</th>
                  <th className="text-right font-medium pb-2 px-2">Sản lượng (Lít)</th>
                  <th className="text-right font-medium pb-2 px-2">Doanh thu (5111)</th>
                  <th className="text-right font-medium pb-2 px-2">Tổng bán (có VAT)</th>
                  <th className="text-right font-medium pb-2 px-2">Thu tiền mặt trạm</th>
                  <th className="text-right font-medium pb-2 pl-2">Đã nộp / Chi quỹ trạm</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 print:divide-slate-300">
                {stationRows.map((st) => (
                  <tr key={st.id} className="break-inside-avoid">
                    <td className="py-2.5 pr-3">
                      <span className="font-bold text-slate-800">{st.station_code}</span>
                      <span className="text-slate-500 ml-1.5">{st.station_name}</span>
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums text-slate-600">
                      {st.invoiceCount}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums text-slate-600">
                      {st.litersSold > 0 ? formatLiters(st.litersSold) : '—'}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums font-medium text-slate-800">
                      {formatVnd(st.revExVat)}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums font-bold text-slate-900">
                      {formatVnd(st.totalSalesWithVat)}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums text-emerald-700">
                      {formatVnd(st.cashInAtStation)}
                    </td>
                    <td className="py-2.5 pl-2 text-right tabular-nums text-slate-700">
                      {formatVnd(st.cashDepositedOut)}
                    </td>
                  </tr>
                ))}
                <tr className="border-t-2 border-slate-200 font-bold break-inside-avoid">
                  <td className="py-2.5 pr-3 text-slate-900">TỔNG CỘNG TOÀN CÔNG TY</td>
                  <td className="py-2.5 px-2 text-right tabular-nums">{stationTotals.invoiceCount}</td>
                  <td className="py-2.5 px-2 text-right tabular-nums">
                    {stationTotals.litersSold > 0 ? formatLiters(stationTotals.litersSold) : '—'}
                  </td>
                  <td className="py-2.5 px-2 text-right tabular-nums">{formatVnd(stationTotals.revExVat)}</td>
                  <td className="py-2.5 px-2 text-right tabular-nums text-slate-900">
                    {formatVnd(stationTotals.totalSalesWithVat)}
                  </td>
                  <td className="py-2.5 px-2 text-right tabular-nums text-emerald-700">
                    {formatVnd(stationTotals.cashInAtStation)}
                  </td>
                  <td className="py-2.5 pl-2 text-right tabular-nums">
                    {formatVnd(stationTotals.cashDepositedOut)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          {stationRows.some((st) => st.periodM16Liters > 0 && st.uninvoicedM16Gap > 1) && (
            <div className="rounded-xl bg-amber-50/80 border border-amber-200/70 px-4 py-2.5 text-xs text-amber-900 space-y-1">
              <p className="font-semibold">
                Lưu ý vận hành — Sản lượng trụ bơm M16 chưa xuất đủ HĐĐT trong kỳ:
              </p>
              {stationRows
                .filter((st) => st.periodM16Liters > 0 && st.uninvoicedM16Gap > 1)
                .map((st) => (
                  <p key={`gap-${st.id}`} className="tabular-nums">
                    • <b>{st.station_code}</b>: Thực bán M16{' '}
                    <b>{formatLiters(st.periodM16Liters)} L</b> vs HĐĐT đã hạch toán{' '}
                    <b>{formatLiters(st.litersSold)} L</b> → Đang tồn đọng{' '}
                    <b className="text-rose-700">+{formatLiters(st.uninvoicedM16Gap)} L</b> chưa ra hóa đơn
                    (tồn kho sổ sách 156 sẽ cao hơn tồn thực tế trong bồn đúng phần này).
                  </p>
                ))}
            </div>
          )}
        </div>

        {/* KHỐI 4: TOP CÔNG NỢ PHẢI THU (131) & PHẢI TRẢ / GIẢI NGÂN DƯ NCC (331) */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 print:grid-cols-2 print:gap-3 break-inside-avoid">
          <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 space-y-3 print:rounded-none print:border print:border-slate-300 print:p-3 print:shadow-none">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">4A. Top 5 Khách Hàng Nợ B2B (TK 131)</h3>
              <span className="text-xs font-bold text-slate-800 tabular-nums">
                Tổng B2B: {formatVnd(debtSummary.b2bReceivableTotal)}
              </span>
            </div>
            {debtSummary.topDebtors.length === 0 ? (
              <p className="text-xs text-slate-400 py-3">Chưa có công nợ B2B dư Nợ trong kỳ.</p>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {debtSummary.topDebtors.map((d) => (
                  <div key={d.code} className="py-2 flex items-center justify-between gap-2">
                    <span className="text-slate-700 truncate">{d.name}</span>
                    <span className="font-bold text-slate-900 tabular-nums shrink-0">
                      {formatVnd(d.amount)}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
              <span className="text-slate-500">Số dư TK 131 (KHACH_LE — chờ chốt tiền mặt):</span>
              <span
                className={`font-bold tabular-nums ${
                  debtSummary.retail131Balance > 0 ? 'text-amber-700' : 'text-emerald-700'
                }`}
              >
                {formatVnd(debtSummary.retail131Balance)}
              </span>
            </div>
          </div>

          <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 space-y-3 print:rounded-none print:border print:border-slate-300 print:p-3 print:shadow-none">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">4B. Công Nợ Nhà Cung Cấp (TK 331)</h3>
              <span className="text-xs font-bold text-slate-800 tabular-nums">
                Phải trả: {formatVnd(debtSummary.supplierPayableTotal)}
              </span>
            </div>
            {debtSummary.topSuppliers.length === 0 ? (
              <p className="text-xs text-slate-400 py-3">Chưa có số dư công nợ NCC trong kỳ.</p>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {debtSummary.topSuppliers.map((s) => (
                  <div key={s.code} className="py-2 flex items-center justify-between gap-2">
                    <span className="text-slate-700 truncate">{s.name}</span>
                    <div className="text-right tabular-nums shrink-0">
                      {s.payable > 0 && (
                        <span className="font-bold text-slate-900">Nợ: {formatVnd(s.payable)}</span>
                      )}
                      {s.prepaidOrExcess > 0 && (
                        <span className="font-bold text-rose-600">
                          Trả dư / Giải ngân thừa: {formatVnd(s.prepaidOrExcess)}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {debtSummary.supplierPrepaidTotal > 0 && (
              <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
                <span className="text-rose-700 font-medium">
                  Tổng tiền chuyển / giải ngân vượt HĐ tại NCC (Dư Nợ 331):
                </span>
                <span className="font-bold text-rose-700 tabular-nums">
                  {formatVnd(debtSummary.supplierPrepaidTotal)}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Khối chữ ký chỉ hiện khi In A4 */}
        <div className="hidden print:grid grid-cols-3 gap-4 pt-6 text-center text-xs text-black break-inside-avoid">
          <div>
            <p className="font-bold uppercase">Người lập biểu</p>
            <p className="italic text-[10px]">(Ký, ghi rõ họ tên)</p>
          </div>
          <div>
            <p className="font-bold uppercase">Kế toán trưởng</p>
            <p className="italic text-[10px]">(Ký, ghi rõ họ tên)</p>
          </div>
          <div>
            <p className="font-bold uppercase">Giám đốc</p>
            <p className="italic text-[10px]">(Ký, đóng dấu)</p>
          </div>
        </div>
      </div>
    </div>
  );
}
