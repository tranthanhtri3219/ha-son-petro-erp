import React, { useState, useMemo, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import StatusBadge from '../components/StatusBadge';
import {
  Badge,
  Button,
  DataTableShell,
  EmptyState,
} from '../components/ui/IndustrialUI';
import { getTodayVN, getCurrentMonthVN, formatDateVN } from '../utils/vnDate';
import {
  fetchRecurringPaymentBundle,
  computeUpcomingPaymentObligations,
} from '../services/paymentReminderService';
import {
  canActorCheckRequest,
  canActorApproveRequest,
  evaluateRequestAction,
} from '../utils/securityGuards';
import {
  computeCashflowStartingCash,
  filterByStationScope,
  getAllowedStations,
  getDocStatus,
} from '../utils/appSafetyGuards';
import { computeAccountBalance } from '../utils/periodBalanceEngine';
import { runAccountingHealthCheck } from '../utils/accountingHealthCheck';

const formatMoney = (num) => {
  if (num === null || num === undefined || Number.isNaN(Number(num))) return 'Chưa có dữ liệu';
  return `${Math.round(Number(num)).toLocaleString('vi-VN')} ₫`;
};

const formatLiters = (num) => {
  if (num === null || num === undefined || Number.isNaN(Number(num))) return 'Chưa có dữ liệu';
  return `${Math.round(Number(num)).toLocaleString('vi-VN')} L`;
};

const formatPercent = (num) => {
  if (num === null || num === undefined || Number.isNaN(Number(num))) return '—';
  return `${Math.round(Number(num))}%`;
};

const formatHhMmDdMmYyyy = (input) => {
  if (!input) return 'Chưa xác định';
  const d = new Date(input);
  if (!Number.isNaN(d.getTime())) {
    const pad = (n) => String(n).padStart(2, '0');
    const vn = new Date(d.getTime() + (d.getTimezoneOffset() + 420) * 60000);
    return `${pad(vn.getHours())}:${pad(vn.getMinutes())} ${pad(vn.getDate())}/${pad(
      vn.getMonth() + 1
    )}/${vn.getFullYear()}`;
  }
  return String(input);
};

const formatHhMmDdMm = (input) => {
  if (!input) return '';
  const raw = String(input).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return `00:00 ${raw.slice(8, 10)}/${raw.slice(5, 7)}`;
  }
  const d = new Date(raw);
  if (!Number.isNaN(d.getTime())) {
    const pad = (n) => String(n).padStart(2, '0');
    const vn = new Date(d.getTime() + (d.getTimezoneOffset() + 420) * 60000);
    return `${pad(vn.getHours())}:${pad(vn.getMinutes())} ${pad(vn.getDate())}/${pad(
      vn.getMonth() + 1
    )}`;
  }
  return raw;
};

const parseTimestampMs = (input) => {
  if (!input) return null;
  const raw = String(input).trim();
  if (!raw || raw === 'Chưa cập nhật') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const ms = Date.parse(`${raw}T00:00:00+07:00`);
    return Number.isNaN(ms) ? null : ms;
  }
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : ms;
};

export default function Dashboard({ setActiveTab, searchQuery = '' }) {
  const { userProfile } = useAuth();
  const {
    stations = [],
    requests = [],
    allRequests,
    shiftLogs = [],
    lowTankAlerts = [],
    tankLogs = [],
    tankDeliveries = [],
    actOnRequest,
    logAuditEvent,
    unifiedCashflow = {},
    openingBalances,
    allJournalEntries = [],
    manualJournalEntries = [],
    purchaseInvoices = [],
    salesInvoices = [],
    bankLoans = [],
    complianceDocs = [],
    voucherVault = [],
    advanceSettlements = [],
    creditCustomers = [],
    getStationSafeCash,
    systemConfig,
    safeSystemConfig,
  } = useData();

  const roleCode = String(userProfile?.role_code || 'GUEST').toUpperCase();
  const allowedStations = useMemo(
    () => getAllowedStations(userProfile, stations),
    [userProfile, stations]
  );

  const [selectedRequest, setSelectedRequest] = useState(null);
  const [approvalNote, setApprovalNote] = useState('');
  const [actionFeedback, setActionFeedback] = useState({ tone: '', text: '' });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [recurringBundle, setRecurringBundle] = useState({ schedules: [], logs: [] });

  const isExecutiveOrAccountant = ['DIRECTOR', 'ACCOUNTANT'].includes(roleCode);

  useEffect(() => {
    let active = true;
    if (!isExecutiveOrAccountant || !userProfile?.company_id) return undefined;
    fetchRecurringPaymentBundle({ companyId: userProfile.company_id }).then((res) => {
      if (active && !res.error) {
        setRecurringBundle({ schedules: res.schedules || [], logs: res.logs || [] });
      }
    });
    return () => {
      active = false;
    };
  }, [isExecutiveOrAccountant, userProfile?.company_id]);

  const paymentObligations = useMemo(() => {
    if (!isExecutiveOrAccountant) {
      return {
        items: [],
        overdueCount: 0,
        dueSoonCount: 0,
        urgentCount: 0,
        totalUpcomingAmount: 0,
        totalUrgentAmount: 0,
      };
    }
    return computeUpcomingPaymentObligations({
      schedules: recurringBundle.schedules,
      logs: recurringBundle.logs,
      requests: allRequests || requests,
      purchaseInvoices,
      bankLoans,
      complianceDocs,
      stations,
      todayStr: getTodayVN(),
      horizonDays: 30,
    });
  }, [
    isExecutiveOrAccountant,
    recurringBundle.schedules,
    recurringBundle.logs,
    allRequests,
    requests,
    purchaseInvoices,
    bankLoans,
    complianceDocs,
    stations,
  ]);

  const openPaymentRemindersView = () => {
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem('hsp_pending_requests_view', 'REMINDERS');
    }
    setActiveTab('requests');
  };

  const showNotice = (tone, text) => {
    setActionFeedback({ tone, text: String(text || '').replace(/!+$/g, '') });
    setTimeout(() => setActionFeedback({ tone: '', text: '' }), 5000);
  };

  // Xử lý đặt hàng bồn sắp cạn qua Trung tâm Thông báo RBAC nội bộ
  const handleOrderAlert = (tankRow) => {
    if (typeof logAuditEvent === 'function') {
      logAuditEvent({
        action: 'URGENT_PO_SAFETY_ALERT',
        action_name: `Đề nghị đặt hàng bồn mức thấp (${tankRow.station_code})`,
        module: 'TANK_INVENTORY',
        module_name: 'Kho Bồn & Đặt Hàng',
        target_id: tankRow.station_code || 'TRAM',
        target_name: tankRow.tank_label || tankRow.tank_name || 'Bồn chứa',
        note: `Tồn ${Math.round(tankRow.actual_stock).toLocaleString('vi-VN')} L (${tankRow.percent}%), còn đủ ${tankRow.daysText}.`,
      });
    }
    showNotice(
      'ok',
      `Đã ghi nhận yêu cầu đặt hàng nội bộ cho ${tankRow.tank_label} tại ${tankRow.station_code}.`
    );
  };

  // =========================================================================
  // KHỐI 1: DỮ LIỆU 5 CHIP "VIỆC CẦN XỬ LÝ HÔM NAY"
  // =========================================================================
  const scopedShifts = useMemo(
    () => filterByStationScope(shiftLogs, userProfile, 'ALL'),
    [shiftLogs, userProfile]
  );

  const scopedRequests = useMemo(() => {
    const list = Array.isArray(requests) ? requests : [];
    if (roleCode === 'STATION_MGR' || roleCode === 'SALES') {
      return filterByStationScope(list, userProfile, 'ALL');
    }
    return list;
  }, [requests, roleCode, userProfile]);

  const waitingCount = useMemo(() => {
    if (roleCode === 'DIRECTOR') {
      return scopedRequests.filter((r) => r.status === 'CHECKED' || r.status === 'PENDING').length;
    }
    if (roleCode === 'ACCOUNTANT') {
      return scopedRequests.filter((r) => r.status === 'PENDING').length;
    }
    return scopedRequests.filter((r) => r.status !== 'APPROVED' && r.status !== 'REJECTED').length;
  }, [scopedRequests, roleCode]);

  const scopedTanks = useMemo(() => {
    if (roleCode === 'SALES') return [];
    const base = Array.isArray(lowTankAlerts) ? lowTankAlerts : [];
    if (roleCode === 'STATION_MGR') {
      if (allowedStations.length === 0) return [];
      return filterByStationScope(base, userProfile, 'ALL');
    }
    return base;
  }, [lowTankAlerts, roleCode, allowedStations.length, userProfile]);

  // Chuẩn hóa từng bồn cho bảng Khối 3 (kèm trạng thái số đo > 24h & điều kiện nút Đặt hàng)
  const tankRows = useMemo(() => {
    const nowMs = Date.now();
    const safeTankLogs = Array.isArray(tankLogs) ? tankLogs : [];
    const safeDeliveries = Array.isArray(tankDeliveries) ? tankDeliveries : [];

    return scopedTanks
      .map((t, idx) => {
        const matchingLogs = safeTankLogs
          .filter(
            (tl) =>
              tl.station_code === t.station_code &&
              (tl.fuel_type === t.fuel_type ||
                tl.tank_id === t.baremId ||
                (tl.tank_name && t.tank_name && tl.tank_name === t.tank_name))
          )
          .sort((a, b) => String(a.log_date || '') < String(b.log_date || '') ? 1 : -1);

        const latestLog = matchingLogs[0] || null;
        const hasImportedDelivery = safeDeliveries.some(
          (d) =>
            d.station_code === t.station_code &&
            (d.fuel_type === t.fuel_type || d.tank_id === t.baremId)
        );
        const hasMeasurement =
          Boolean(latestLog) ||
          hasImportedDelivery ||
          (t.latest_log_date && t.latest_log_date !== 'Chưa cập nhật');

        const rawPct = Number(t.current_percent);
        const percent =
          hasMeasurement && Number.isFinite(rawPct) ? Math.max(0, Math.min(100, Math.round(rawPct))) : null;

        const avgSales = Number(latestLog?.egas_sold_liters ?? t.avg_daily_sales ?? 0);
        const rawDays = Number(t.days_remaining);
        const daysKnown =
          hasMeasurement &&
          avgSales > 0 &&
          Number.isFinite(rawDays) &&
          rawDays >= 0;
        const daysRounded = daysKnown ? Math.max(0, Math.round(rawDays)) : null;
        const daysText = daysKnown ? `${daysRounded} ngày` : 'Chưa xác định';

        let statusLabel = 'Chưa có số đo';
        let statusTone = 'neutral';
        let barColor = 'bg-[var(--surface-muted)]';

        if (hasMeasurement && percent !== null) {
          if (percent < 25) {
            statusLabel = 'Cận đáy';
            statusTone = 'flame';
            barColor = 'bg-[var(--flame)]';
          } else if (percent <= 40) {
            statusLabel = 'Cần đặt';
            statusTone = 'fuel';
            barColor = 'bg-[var(--fuel)]';
          } else {
            statusLabel = 'Đủ';
            statusTone = 'ok';
            barColor = 'bg-[var(--teal)]';
          }
        }

        const measuredTimestamp =
          latestLog?.created_at || latestLog?.measured_at || latestLog?.log_date || t.latest_log_date;
        const measuredMs = parseTimestampMs(measuredTimestamp);
        const isStaleOver24h =
          hasMeasurement && measuredMs !== null && nowMs - measuredMs > 24 * 3600 * 1000;
        const staleCaption = isStaleOver24h ? `đo lúc ${formatHhMmDdMm(measuredTimestamp)}` : '';

        const canOrder =
          (statusLabel === 'Cần đặt' || statusLabel === 'Cận đáy') && daysKnown === true;

        const shortTankName = String(t.tank_name || '')
          .split(':')[0]
          .trim() || `B-${idx + 1}`;
        const fuelLabelMap = {
          RON95_III: 'Xăng E10 RON 95-III',
          RON95_V: 'Xăng E10 RON 95-V',
          E5_RON92: 'Xăng E5 RON 92',
          DO_005S: 'Dầu DO 0,05S',
          DO_0001S: 'Dầu DO 0,001S-V',
        };

        return {
          ...t,
          tank_label: shortTankName,
          fuel_display: fuelLabelMap[t.fuel_type] || t.fuel_type || 'Nhiên liệu',
          hasMeasurement,
          percent,
          daysKnown,
          daysText,
          statusLabel,
          statusTone,
          barColor,
          staleCaption,
          canOrder,
        };
      })
      .sort((a, b) => {
        const scoreA = a.percent === null ? 999 : a.percent;
        const scoreB = b.percent === null ? 999 : b.percent;
        return scoreA - scoreB;
      });
  }, [scopedTanks, tankLogs, tankDeliveries]);

  const lowTanksBelow25Count = useMemo(
    () => tankRows.filter((r) => r.hasMeasurement && r.percent !== null && r.percent < 25).length,
    [tankRows]
  );

  const scopedCreditCustomers = useMemo(() => {
    const list = (Array.isArray(creditCustomers) ? creditCustomers : []).filter(
      (c) => !c.is_retail_pool && c.customer_code !== 'KH-LE'
    );
    if (roleCode === 'STATION_MGR') {
      return filterByStationScope(list, userProfile, 'ALL');
    }
    return list;
  }, [creditCustomers, roleCode, userProfile]);

  const overdueDebtCount = useMemo(
    () => scopedCreditCustomers.filter((c) => Boolean(c.has_overdue_invoice)).length,
    [scopedCreditCustomers]
  );

  const unpostedDocsCount = useMemo(() => {
    const unpostedShifts = scopedShifts.filter((s) => getDocStatus(s, 'shift') !== 'POSTED').length;
    if (roleCode === 'STATION_MGR') {
      return unpostedShifts;
    }
    if (roleCode === 'SALES') {
      return (salesInvoices || []).filter(
        (inv) => String(inv?.doc_status || 'DRAFT').toUpperCase() !== 'POSTED'
      ).length;
    }
    const unpostedPurchases = (purchaseInvoices || []).filter(
      (inv) => String(inv?.doc_status || 'DRAFT').toUpperCase() !== 'POSTED'
    ).length;
    const unpostedSales = (salesInvoices || []).filter(
      (inv) => String(inv?.doc_status || 'DRAFT').toUpperCase() !== 'POSTED'
    ).length;
    const unpostedJournals = (manualJournalEntries || []).filter(
      (je) => !je?.is_cancelled && String(je?.doc_status || 'DRAFT').toUpperCase() !== 'POSTED'
    ).length;
    return unpostedShifts + unpostedPurchases + unpostedSales + unpostedJournals;
  }, [scopedShifts, roleCode, purchaseInvoices, salesInvoices, manualJournalEntries]);

  const healthCheckFailCount = useMemo(() => {
    if (!['DIRECTOR', 'ACCOUNTANT'].includes(roleCode)) return 0;
    const activeMonth = getCurrentMonthVN();
    const hasAccountingData =
      (allJournalEntries || []).length > 0 ||
      (shiftLogs || []).length > 0 ||
      (purchaseInvoices || []).length > 0 ||
      (salesInvoices || []).length > 0;
    if (!hasAccountingData) return 0;

    const cfg = safeSystemConfig || systemConfig || {};
    const res = runAccountingHealthCheck(activeMonth, {
      allJournalEntries,
      salesInvoices,
      purchaseInvoices,
      shiftLogs,
      voucherVault,
      advanceSettlements,
      requests: allRequests || requests,
      nonCashPaymentThreshold: cfg?.accountingTax?.nonCashPaymentThreshold || 5000000,
      monthly_rounding_tolerance: cfg?.accountingTax?.monthly_rounding_tolerance || 50000,
      systemConfig: cfg,
      tanks: cfg?.tanks || [],
      openingBalances,
    });
    return Number(res?.errorCount || 0) + Number(res?.unverifiedCount || 0);
  }, [
    roleCode,
    allJournalEntries,
    shiftLogs,
    purchaseInvoices,
    salesInvoices,
    voucherVault,
    advanceSettlements,
    allRequests,
    requests,
    safeSystemConfig,
    systemConfig,
    openingBalances,
  ]);

  const actionChips = useMemo(
    () => [
      {
        id: 'requests',
        label: 'Đề nghị chờ duyệt',
        count: waitingCount,
        targetTab: 'requests',
      },
      {
        id: 'tanks',
        label: 'Bồn dưới 25%',
        count: lowTanksBelow25Count,
        targetTab: 'tanks',
      },
      {
        id: 'credits',
        label: 'Công nợ quá hạn',
        count: overdueDebtCount,
        targetTab: 'credits',
      },
      {
        id: 'unposted',
        label: 'Chứng từ chưa ghi sổ',
        count: unpostedDocsCount,
        targetTab: ['DIRECTOR', 'ACCOUNTANT'].includes(roleCode)
          ? 'accounting_gl'
          : roleCode === 'SALES'
          ? 'sales_hub'
          : 'shifts',
      },
      {
        id: 'health',
        label: 'Kiểm tra sổ chưa đạt',
        count: healthCheckFailCount,
        targetTab: ['DIRECTOR', 'ACCOUNTANT'].includes(roleCode) ? 'accounting_gl' : 'dashboard',
      },
      ...(isExecutiveOrAccountant
        ? [
            {
              id: 'payment_reminders',
              label: 'Khoản chi sắp đến hạn',
              count: paymentObligations.urgentCount,
              targetTab: 'requests',
              openReminders: true,
            },
          ]
        : []),
    ],
    [
      waitingCount,
      lowTanksBelow25Count,
      overdueDebtCount,
      unpostedDocsCount,
      healthCheckFailCount,
      roleCode,
      isExecutiveOrAccountant,
      paymentObligations.urgentCount,
    ]
  );

  const hasAnyActionItem = useMemo(
    () => actionChips.some((chip) => chip.count > 0),
    [actionChips]
  );

  // =========================================================================
  // KHỐI 2: SỐ LIỆU TRONG NGÀY (4 Ô KPI)
  // =========================================================================
  const stationCashInfo = useMemo(() => {
    if (roleCode === 'STATION_MGR' && typeof getStationSafeCash === 'function') {
      const target =
        userProfile?.assigned_station_id || userProfile?.station_code || userProfile?.station_id;
      if (!target) return null;
      return getStationSafeCash(target);
    }
    return null;
  }, [roleCode, getStationSafeCash, userProfile]);

  const cashKpi = useMemo(() => {
    if (roleCode === 'SALES') {
      return {
        valueText: 'Chưa có dữ liệu',
        hasValue: false,
        subText: 'Ẩn quỹ tiền mặt theo phân quyền',
        targetTab: 'credits',
      };
    }
    if (roleCode === 'STATION_MGR') {
      if (!stationCashInfo || stationCashInfo.safeCash === undefined || stationCashInfo.safeCash === null) {
        return {
          valueText: 'Chưa có dữ liệu',
          hasValue: false,
          subText: 'Két trạm chưa có số dư ca',
          targetTab: 'shifts',
        };
      }
      return {
        valueText: formatMoney(stationCashInfo.safeCash),
        hasValue: true,
        subText: `Két trạm: ${formatMoney(stationCashInfo.safeCash)} · Hạn mức: ${formatMoney(
          stationCashInfo.safeLimit || 0
        )}`,
        targetTab: 'shifts',
      };
    }

    const hasOpening = Array.isArray(openingBalances?.accounts)
      ? openingBalances.accounts.length > 0
      : Array.isArray(openingBalances) && openingBalances.length > 0;
    const hasLedgerCash =
      hasOpening ||
      (shiftLogs || []).length > 0 ||
      (allJournalEntries || []).length > 0 ||
      (unifiedCashflow?.transactions || []).length > 0;
    const cashMeta = computeCashflowStartingCash(unifiedCashflow);

    if (!hasLedgerCash || !cashMeta.hasData || cashMeta.startingCash === null) {
      return {
        valueText: 'Chưa có dữ liệu',
        hasValue: false,
        subText: 'Két: Chưa có dữ liệu · NH: Chưa có dữ liệu',
        targetTab: 'treasury_loans',
      };
    }

    return {
      valueText: formatMoney(cashMeta.startingCash),
      hasValue: true,
      subText: `Két: ${formatMoney(cashMeta.balance111)} · NH: ${formatMoney(cashMeta.balance112)}`,
      targetTab: 'treasury_loans',
    };
  }, [roleCode, stationCashInfo, openingBalances, shiftLogs, allJournalEntries, unifiedCashflow]);

  const shiftDailyStats = useMemo(() => {
    if (!Array.isArray(scopedShifts) || scopedShifts.length === 0) {
      return {
        hasValue: false,
        revenueText: 'Chưa có dữ liệu',
        revenueSub: 'Chưa phát sinh ca bán hàng',
        volumeText: 'Chưa có dữ liệu',
        volumeSub: 'Chưa có số liệu vòi bơm',
      };
    }

    const todayStr = getTodayVN();
    const dates = [...new Set(scopedShifts.map((s) => s.shift_date).filter(Boolean))].sort((a, b) =>
      b.localeCompare(a)
    );
    const activeDate = dates.includes(todayStr) ? todayStr : dates[0];
    const prevDate = dates.find((d) => d < activeDate) || null;

    const currentShifts = scopedShifts.filter((s) => s.shift_date === activeDate);
    const prevShifts = prevDate ? scopedShifts.filter((s) => s.shift_date === prevDate) : [];

    const totalRev = currentShifts.reduce((sum, s) => sum + Number(s.egas_revenue || 0), 0);
    const prevRev = prevShifts.reduce((sum, s) => sum + Number(s.egas_revenue || 0), 0);

    let revenueSub = activeDate
      ? `kỳ ca ngày ${activeDate.slice(8, 10)}/${activeDate.slice(5, 7)}/${activeDate.slice(0, 4)}`
      : 'doanh thu chốt ca M16';
    if (prevRev > 0) {
      const deltaPct = ((totalRev - prevRev) / prevRev) * 100;
      const sign = deltaPct >= 0 ? '+' : '';
      revenueSub = `so với hôm qua: ${sign}${deltaPct.toFixed(1).replace('.', ',')}%`;
    }

    let totalLiters = 0;
    let ron95Liters = 0;
    let doLiters = 0;
    currentShifts.forEach((s) => {
      (s.nozzle_readings || []).forEach((nz) => {
        const liters = Number(nz?.sold_liters || 0);
        totalLiters += liters;
        const ft = String(nz?.fuel_type || '').toUpperCase();
        if (ft.includes('DO')) {
          doLiters += liters;
        } else {
          ron95Liters += liters;
        }
      });
    });

    return {
      hasValue: true,
      revenueText: formatMoney(totalRev),
      revenueSub,
      volumeText: formatLiters(totalLiters),
      volumeSub: `RON95: ${formatLiters(ron95Liters)} · DO: ${formatLiters(doLiters)}`,
    };
  }, [scopedShifts]);

  const receivablesKpi = useMemo(() => {
    const accountsList = Array.isArray(openingBalances?.accounts)
      ? openingBalances.accounts
      : Array.isArray(openingBalances)
      ? openingBalances
      : [];
    const has131Ledger =
      accountsList.some((a) => String(a?.account_code || a?.accountCode || '').startsWith('131')) ||
      (allJournalEntries || []).some(
        (e) =>
          String(e?.debit_account || '').startsWith('131') ||
          String(e?.credit_account || '').startsWith('131')
      );

    if (roleCode !== 'STATION_MGR' && has131Ledger) {
      const bal131 = computeAccountBalance('131', accountsList, allJournalEntries);
      return {
        hasValue: true,
        valueText: formatMoney(bal131.endingNet),
        subText: `${overdueDebtCount} quá hạn · ${scopedCreditCustomers.length} khách B2B`,
      };
    }

    if (scopedCreditCustomers.length > 0) {
      const sumDebt = scopedCreditCustomers.reduce(
        (sum, c) => sum + Number(c?.current_debt ?? c?.opening_debt ?? 0),
        0
      );
      return {
        hasValue: true,
        valueText: formatMoney(sumDebt),
        subText: `${overdueDebtCount} quá hạn · ${scopedCreditCustomers.length} khách B2B`,
      };
    }

    return {
      hasValue: false,
      valueText: 'Chưa có dữ liệu',
      subText: 'Chưa phát sinh công nợ 131',
    };
  }, [openingBalances, allJournalEntries, roleCode, scopedCreditCustomers, overdueDebtCount]);

  // =========================================================================
  // KHỐI 4: LUỒNG PHÊ DUYỆT GẦN NHẤT (TỐI ĐA 5 DÒNG)
  // =========================================================================
  const filteredRequests = useMemo(() => {
    const q = (searchQuery || '').trim().toLowerCase();
    const list = [...scopedRequests].sort((a, b) =>
      String(b?.created_at || '').localeCompare(String(a?.created_at || ''))
    );
    if (!q) return list;
    return list.filter(
      (r) =>
        (r.request_code || '').toLowerCase().includes(q) ||
        (r.title || '').toLowerCase().includes(q) ||
        (r.requester_name || '').toLowerCase().includes(q) ||
        (r.station_name || '').toLowerCase().includes(q)
    );
  }, [scopedRequests, searchQuery]);

  const handleExportCSV = () => {
    const headers = ['Mã phiếu', 'Nội dung', 'Người đề nghị', 'Số tiền', 'Trạng thái', 'Thời gian'];
    const rows = filteredRequests.map((r) => [
      `"${r.request_code || ''}"`,
      `"${(r.title || '').replace(/"/g, '""')}"`,
      `"${(r.requester_name || '').replace(/"/g, '""')}"`,
      r.amount || 0,
      `"${r.status || ''}"`,
      `"${formatHhMmDdMmYyyy(r.created_at)}"`,
    ]);

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map((e) => e.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    const companySlug = (systemConfig?.companyLegal?.shortName || 'PetroERP').replace(/\s+/g, '_');
    link.setAttribute('download', `Bao_cao_trinh_ky_${companySlug}_${getTodayVN()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleQuickAction = async (nextStatus) => {
    if (!selectedRequest || !actOnRequest) return;
    const guard = evaluateRequestAction({
      req: selectedRequest,
      actor: userProfile,
      actionStatus: nextStatus,
    });
    if (!guard.allowed) {
      showNotice('flame', guard.error || 'Không đủ điều kiện phê duyệt theo quy chế kiểm soát nội bộ.');
      return;
    }

    setIsSubmitting(true);
    try {
      await actOnRequest(selectedRequest.id, nextStatus, approvalNote);
      setApprovalNote('');
      setSelectedRequest(null);
      showNotice('ok', 'Đã cập nhật trạng thái đề nghị thành công.');
    } catch (err) {
      showNotice('flame', err?.message || 'Không đủ điều kiện phê duyệt theo quy chế kiểm soát nội bộ.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const canCheckSelected = selectedRequest
    ? canActorCheckRequest(selectedRequest, userProfile)
    : false;
  const canApproveSelected = selectedRequest
    ? canActorApproveRequest(selectedRequest, userProfile)
    : false;

  return (
    <div className="space-y-[20px]">
      {/* Tiêu đề trang + Tối đa 1 nút chính */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="erp-page-title">Tổng quan</h1>
          <p className="text-[13px] leading-5 text-[var(--mute)] truncate">
            {userProfile?.full_name} · {userProfile?.station_name || 'Khối Văn phòng'}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="secondary"
            size="md"
            icon="ph-download-simple"
            onClick={handleExportCSV}
          >
            Xuất báo cáo
          </Button>
          <Button
            variant="primary"
            size="md"
            icon="ph-plus"
            onClick={() => setActiveTab('requests')}
          >
            Tạo đề xuất
          </Button>
        </div>
      </div>

      {actionFeedback.text && (
        <div
          className={`px-3 py-2 rounded-[var(--radius-md)] border text-[13px] flex items-center justify-between gap-3 ${
            actionFeedback.tone === 'flame'
              ? 'bg-[var(--flame-soft)] border-[var(--flame)] text-[var(--flame)]'
              : 'bg-[var(--ok-soft)] border-[var(--line)] text-[var(--ok)]'
          }`}
        >
          <span>{actionFeedback.text}</span>
          <Button
            variant="link"
            size="sm"
            onClick={() => setActionFeedback({ tone: '', text: '' })}
          >
            Đóng
          </Button>
        </div>
      )}

      {/* =====================================================================
          KHỐI 1: VIỆC CẦN XỬ LÝ HÔM NAY (5 CHIP)
          ===================================================================== */}
      <section aria-label="Việc cần xử lý hôm nay" className="space-y-2">
        <h2 className="erp-card-title">Việc cần xử lý hôm nay</h2>
        {!hasAnyActionItem ? (
          <p className="text-[13px] leading-5 font-medium text-[var(--ok)]">
            Không có việc cần xử lý
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-[8px]">
            {actionChips.map((chip) => {
              const isActive = chip.count > 0;
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => (chip.openReminders ? openPaymentRemindersView() : setActiveTab(chip.targetTab))}
                  className={`h-[40px] px-[12px] inline-flex items-center gap-[8px] bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--line-strong)] rounded-[var(--radius-md)] text-[13px] leading-5 cursor-pointer ${
                    isActive ? 'text-[var(--ink)] font-semibold' : 'text-[var(--mute)] font-normal'
                  }`}
                >
                  {isActive && (
                    <span
                      className="w-1.5 h-1.5 rounded-full bg-[var(--flame)] shrink-0"
                      aria-hidden="true"
                    />
                  )}
                  <span>
                    {chip.label} (<span className="tabular-nums">{chip.count}</span>)
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* =====================================================================
          KHỐI 2: SỐ LIỆU TRONG NGÀY (4 Ô KPI)
          ===================================================================== */}
      <section aria-label="Số liệu trong ngày" className="space-y-2">
        <h2 className="erp-card-title">Số liệu trong ngày</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-[16px]">
          {/* Ô 1: Tiền khả dụng */}
          <div
            onClick={() => setActiveTab(cashKpi.targetTab)}
            className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--line-strong)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5 cursor-pointer"
          >
            <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
              Tiền khả dụng
            </span>
            <div
              className={
                cashKpi.hasValue
                  ? 'erp-kpi-value truncate'
                  : 'text-[15px] font-semibold leading-6 text-[var(--mute)] truncate'
              }
            >
              {cashKpi.valueText}
            </div>
            <span className="text-[11px] leading-4 text-[var(--mute)] tabular-nums truncate">
              {cashKpi.subText}
            </span>
          </div>

          {/* Ô 2: Doanh thu ca hôm nay */}
          <div
            onClick={() => setActiveTab('shifts')}
            className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--line-strong)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5 cursor-pointer"
          >
            <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
              Doanh thu ca hôm nay
            </span>
            <div
              className={
                shiftDailyStats.hasValue
                  ? 'erp-kpi-value truncate'
                  : 'text-[15px] font-semibold leading-6 text-[var(--mute)] truncate'
              }
            >
              {shiftDailyStats.revenueText}
            </div>
            <span className="text-[11px] leading-4 text-[var(--mute)] tabular-nums truncate">
              {shiftDailyStats.revenueSub}
            </span>
          </div>

          {/* Ô 3: Sản lượng bán hôm nay */}
          <div
            onClick={() => setActiveTab('shifts')}
            className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--line-strong)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5 cursor-pointer"
          >
            <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
              Sản lượng bán hôm nay
            </span>
            <div
              className={
                shiftDailyStats.hasValue
                  ? 'erp-kpi-value truncate'
                  : 'text-[15px] font-semibold leading-6 text-[var(--mute)] truncate'
              }
            >
              {shiftDailyStats.volumeText}
            </div>
            <span className="text-[11px] leading-4 text-[var(--mute)] tabular-nums truncate">
              {shiftDailyStats.volumeSub}
            </span>
          </div>

          {/* Ô 4: Công nợ phải thu */}
          <div
            onClick={() => setActiveTab('credits')}
            className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--line-strong)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5 cursor-pointer"
          >
            <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
              Công nợ phải thu
            </span>
            <div
              className={
                receivablesKpi.hasValue
                  ? 'erp-kpi-value truncate'
                  : 'text-[15px] font-semibold leading-6 text-[var(--mute)] truncate'
              }
            >
              {receivablesKpi.valueText}
            </div>
            <span className="text-[11px] leading-4 text-[var(--mute)] tabular-nums truncate">
              {receivablesKpi.subText}
            </span>
          </div>
        </div>
      </section>

      {/* =====================================================================
          KHỐI 2B: LỊCH CẦN CHI SẮP TỚI (KẾ TOÁN & GIÁM ĐỐC)
          ===================================================================== */}
      {isExecutiveOrAccountant && (
        <section aria-label="Lịch cần chi sắp tới" className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="erp-card-title">Lịch cần chi sắp tới (30 ngày)</h2>
              {paymentObligations.overdueCount > 0 && (
                <Badge tone="flame" variant="soft">
                  {paymentObligations.overdueCount} quá hạn
                </Badge>
              )}
              {paymentObligations.dueSoonCount > 0 && (
                <Badge tone="amber" variant="soft">
                  {paymentObligations.dueSoonCount} sắp đến hạn
                </Badge>
              )}
              {paymentObligations.totalUpcomingAmount > 0 && (
                <span className="text-[12px] text-[var(--mute)] tabular-nums">
                  Dự chi: <strong className="text-[var(--ink)]">{formatMoney(paymentObligations.totalUpcomingAmount)}</strong>
                </span>
              )}
            </div>
            <Button variant="link" size="sm" onClick={openPaymentRemindersView}>
              Quản lý lịch chi ({paymentObligations.items.length})
            </Button>
          </div>

          {paymentObligations.items.length === 0 ? (
            <div className="px-4 py-3 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-wrap items-center justify-between gap-2 text-[13px] text-[var(--mute)]">
              <span>
                Không có khoản chi định kỳ, hóa đơn NCC hoặc khoản vay nào đến hạn trong 30 ngày tới.
              </span>
              <Button variant="secondary" size="sm" onClick={openPaymentRemindersView}>
                Thiết lập lịch chi định kỳ
              </Button>
            </div>
          ) : (
            <DataTableShell>
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Hạn chi</th>
                    <th>Tình trạng</th>
                    <th>Nguồn</th>
                    <th>Nội dung cần chi</th>
                    <th className="num">Số tiền dự kiến</th>
                  </tr>
                </thead>
                <tbody>
                  {paymentObligations.items.slice(0, 5).map((item) => (
                    <tr
                      key={item.uid}
                      onClick={openPaymentRemindersView}
                      className="cursor-pointer hover:bg-[var(--surface-muted)]/60"
                    >
                      <td className="erp-mono text-[13px] whitespace-nowrap">{formatDateVN(item.dueDate)}</td>
                      <td className="whitespace-nowrap">
                        <Badge
                          tone={
                            item.urgency === 'OVERDUE' || item.urgency === 'DUE_TODAY'
                              ? 'flame'
                              : item.urgency === 'DUE_SOON'
                              ? 'amber'
                              : 'slate'
                          }
                          variant="soft"
                        >
                          {item.urgency === 'OVERDUE'
                            ? `Quá hạn ${Math.abs(item.daysLeft)} ngày`
                            : item.urgency === 'DUE_TODAY'
                            ? 'Hôm nay'
                            : `Còn ${item.daysLeft} ngày`}
                        </Badge>
                      </td>
                      <td className="whitespace-nowrap">
                        <Badge tone={item.source === 'RECURRING' ? 'teal' : 'slate'} variant="soft">
                          {item.sourceLabel}
                        </Badge>
                      </td>
                      <td className="text-[13px]">
                        <div className="font-medium text-[var(--ink)]">{item.title}</div>
                        <div className="text-[11px] text-[var(--mute)]">
                          {item.stationCode}
                          {item.partnerName && item.partnerName !== '—' ? ` · ${item.partnerName}` : ''}
                        </div>
                      </td>
                      <td className="num font-semibold whitespace-nowrap">
                        {item.amount > 0 ? formatMoney(item.amount) : 'Chưa ấn định'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableShell>
          )}
        </section>
      )}

      {/* =====================================================================
          KHỐI 3: MỨC TỒN BỒN (BẢNG PHẲNG, TỐI ĐA 6 DÒNG, ẨN VỚI SALES)
          ===================================================================== */}
      {roleCode !== 'SALES' && (
        <section aria-label="Mức tồn bồn" className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="erp-card-title">Mức tồn bồn</h2>
            {tankRows.length > 6 && (
              <Button variant="link" size="sm" onClick={() => setActiveTab('tanks')}>
                Xem tất cả
              </Button>
            )}
          </div>

          {tankRows.length === 0 ? (
            <EmptyState
              message={
                roleCode === 'STATION_MGR' && allowedStations.length === 0
                  ? 'Tài khoản chưa được gán trạm phụ trách.'
                  : 'Chưa có dữ liệu mức tồn bồn chứa.'
              }
            />
          ) : (
            <DataTableShell>
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Trạm</th>
                    <th>Bồn</th>
                    <th>Mặt hàng</th>
                    <th className="min-w-[120px]">Thanh mức</th>
                    <th className="num">%</th>
                    <th className="num">Lít hiện có / dung tích</th>
                    <th className="num">Ngày còn đủ</th>
                    <th>Trạng thái</th>
                    <th className="text-right">Hành động</th>
                  </tr>
                </thead>
                <tbody>
                  {tankRows.slice(0, 6).map((row) => (
                    <tr key={row.baremId || `${row.station_code}-${row.tank_label}`}>
                      <td className="erp-mono text-[13px] font-medium whitespace-nowrap">
                        {row.station_code}
                      </td>
                      <td className="whitespace-nowrap">
                        <div className="erp-mono text-[13px] text-[var(--ink)]">{row.tank_label}</div>
                        {row.staleCaption && (
                          <div className="text-[11px] leading-4 text-[var(--mute)] tabular-nums">
                            {row.staleCaption}
                          </div>
                        )}
                      </td>
                      <td className="text-[13px] whitespace-nowrap">{row.fuel_display}</td>
                      <td>
                        <div className="w-[110px] h-[6px] rounded-[3px] bg-[var(--surface-muted)] overflow-hidden">
                          <div
                            className={`h-full rounded-[3px] ${row.barColor}`}
                            style={{ width: `${row.percent !== null ? row.percent : 0}%` }}
                          />
                        </div>
                      </td>
                      <td className="num font-semibold whitespace-nowrap">
                        {formatPercent(row.percent)}
                      </td>
                      <td className="num whitespace-nowrap">
                        {row.hasMeasurement
                          ? `${Math.round(Number(row.actual_stock || 0)).toLocaleString(
                              'vi-VN'
                            )} / ${Math.round(Number(row.max_capacity || 0)).toLocaleString(
                              'vi-VN'
                            )} L`
                          : 'Chưa có số đo'}
                      </td>
                      <td className="num whitespace-nowrap">{row.daysText}</td>
                      <td className="whitespace-nowrap">
                        <Badge tone={row.statusTone} variant="soft">
                          {row.statusLabel}
                        </Badge>
                      </td>
                      <td className="text-right whitespace-nowrap">
                        {row.canOrder ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => handleOrderAlert(row)}
                          >
                            Đặt hàng
                          </Button>
                        ) : (
                          <span className="text-[11px] text-[var(--mute)]">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {tankRows.length > 6 && (
                <div className="px-3 py-2 border-t border-[var(--line)] bg-[var(--surface)] flex justify-end">
                  <Button variant="link" size="sm" onClick={() => setActiveTab('tanks')}>
                    Xem tất cả
                  </Button>
                </div>
              )}
            </DataTableShell>
          )}
        </section>
      )}

      {/* =====================================================================
          KHỐI 4: LUỒNG PHÊ DUYỆT GẦN NHẤT (TỐI ĐA 5 DÒNG, ĐỦ 6 CỘT)
          ===================================================================== */}
      <section aria-label="Luồng phê duyệt gần nhất" className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="erp-card-title">Luồng phê duyệt gần nhất</h2>
          <Button variant="link" size="sm" onClick={() => setActiveTab('requests')}>
            Xem tất cả
          </Button>
        </div>

        <DataTableShell>
          <table className="erp-table">
            <thead>
              <tr>
                <th>Mã phiếu</th>
                <th>Nội dung</th>
                <th>Người đề nghị</th>
                <th className="num">Số tiền</th>
                <th>Trạng thái</th>
                <th>Thời gian</th>
              </tr>
            </thead>
            <tbody>
              {filteredRequests.length === 0 ? (
                <tr>
                  <td colSpan={6} className="text-center py-6 text-[13px] text-[var(--mute)]">
                    Chưa có đề nghị phê duyệt nào
                  </td>
                </tr>
              ) : (
                filteredRequests.slice(0, 5).map((req) => (
                  <tr
                    key={req.id}
                    onClick={() => setSelectedRequest(req)}
                    className="cursor-pointer"
                  >
                    <td className="erp-mono text-[13px] font-medium whitespace-nowrap">
                      {req.request_code}
                    </td>
                    <td className="text-[13px] max-w-[320px]">
                      <div className="truncate font-medium text-[var(--ink)]">{req.title}</div>
                    </td>
                    <td className="text-[13px] whitespace-nowrap">{req.requester_name}</td>
                    <td className="num font-semibold whitespace-nowrap">
                      {Number(req.amount || 0) > 0 ? formatMoney(req.amount) : '—'}
                    </td>
                    <td className="whitespace-nowrap">
                      <StatusBadge status={req.status} />
                    </td>
                    <td className="text-[12px] text-[var(--mute)] tabular-nums whitespace-nowrap">
                      {formatHhMmDdMmYyyy(req.created_at)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </DataTableShell>
      </section>

      {/* Modal Xem Nhanh & Ký Duyệt 2 cấp + Maker-Checker */}
      {selectedRequest && (
        <div className="fixed inset-0 bg-[#12232B]/40 z-50 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-lg w-full border border-[var(--line)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="erp-mono text-[11px] font-semibold text-[var(--teal)]">
                  {selectedRequest.request_code}
                </span>
                <h3 className="erp-card-title truncate mt-0.5">{selectedRequest.title}</h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRequest(null)}
                aria-label="Đóng hộp thoại"
                className="w-8 h-8 rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--ink)] hover:bg-[var(--surface-muted)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-[16px] leading-none" aria-hidden="true" />
              </button>
            </div>

            <div className="p-4 space-y-3 text-[13px]">
              <div className="grid grid-cols-2 gap-3 bg-[var(--surface-muted)] p-3 rounded-[var(--radius-md)] border border-[var(--line)]">
                <div>
                  <p className="erp-label">Người đề nghị</p>
                  <p className="font-semibold text-[var(--ink)] mt-0.5">
                    {selectedRequest.requester_name}
                  </p>
                </div>
                <div>
                  <p className="erp-label">Đơn vị / Trạm</p>
                  <p className="font-semibold text-[var(--ink)] mt-0.5">
                    {selectedRequest.station_name}
                  </p>
                </div>
                <div>
                  <p className="erp-label">Số tiền đề nghị</p>
                  <p className="tabular-nums font-semibold text-[var(--ink)] mt-0.5">
                    {Number(selectedRequest.amount || 0) > 0
                      ? formatMoney(selectedRequest.amount)
                      : 'Không phát sinh chi'}
                  </p>
                </div>
                <div>
                  <p className="erp-label">Trạng thái</p>
                  <div className="mt-1">
                    <StatusBadge status={selectedRequest.status} />
                  </div>
                </div>
              </div>

              <div>
                <p className="erp-label mb-1">Nội dung / Lý do chi tiết</p>
                <div className="text-[var(--ink)] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-3 leading-5">
                  {selectedRequest.reason || 'Không có ghi chú bổ sung.'}
                </div>
              </div>

              {(canCheckSelected || canApproveSelected) && (
                <div>
                  <label
                    htmlFor="dashboard-approval-note"
                    className="block erp-label mb-1"
                  >
                    Ý kiến kiểm tra / ghi chú phê duyệt
                  </label>
                  <input
                    id="dashboard-approval-note"
                    type="text"
                    value={approvalNote}
                    onChange={(e) => setApprovalNote(e.target.value)}
                    placeholder="Nhập ghi chú duyệt (nếu có)"
                    className="erp-input w-full"
                    autoFocus
                  />
                </div>
              )}
            </div>

            <div className="px-4 py-3 bg-[var(--surface-muted)] border-t border-[var(--line)] flex items-center justify-end gap-2">
              {canCheckSelected && (
                <>
                  <Button
                    variant="danger"
                    size="md"
                    disabled={isSubmitting}
                    onClick={() => handleQuickAction('REJECTED')}
                  >
                    Từ chối
                  </Button>
                  <Button
                    variant="primary"
                    size="md"
                    icon="ph-check"
                    disabled={isSubmitting}
                    onClick={() => handleQuickAction('CHECKED')}
                  >
                    Xác nhận kiểm tra
                  </Button>
                </>
              )}

              {canApproveSelected && (
                <>
                  <Button
                    variant="danger"
                    size="md"
                    disabled={isSubmitting}
                    onClick={() => handleQuickAction('REJECTED')}
                  >
                    Từ chối
                  </Button>
                  <Button
                    variant="primary"
                    size="md"
                    icon="ph-signature"
                    disabled={isSubmitting}
                    onClick={() => handleQuickAction('APPROVED')}
                  >
                    Duyệt chi
                  </Button>
                </>
              )}

              <Button
                variant="secondary"
                size="md"
                onClick={() => setSelectedRequest(null)}
              >
                Đóng
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
