import React, { useState, useMemo } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData, TT99_CHART_OF_ACCOUNTS } from '../contexts/DataContext';
import { sameStationId } from '../services/stationInfrastructureService';
import ErpProcessHub from '../components/ErpProcessHub';
import CurrencyInput from '../components/CurrencyInput';
import VoucherPreviewModal from '../components/VoucherPreviewModal';
import VoucherDetailEditModal from '../components/VoucherDetailEditModal';
import SearchableSelect from '../components/SearchableSelect';
import PrivateAttachmentPreview from '../components/PrivateAttachmentPreview';
import Requests from './Requests';
import { getTodayVN, getCurrentMonthVN } from '../utils/vnDate';
import { getMonthDateRange } from '../utils/periodBalanceEngine';
import { computeRetail131CashSettlement } from '../utils/gdtAutoClassifyEngine';
import { isSupabaseMode } from '../utils/dataMode';

const DENOMINATIONS = [500000, 200000, 100000, 50000, 20000, 10000, 5000, 2000, 1000];

const CASH_RECEIPT_PRESETS = [
  { id: 'PT_NORMAL', label: 'Phiếu thu thường (Thu khác / Nộp bổ sung)', contra: '711', partnerReq: false, desc: 'Thu tiền mặt nhập quỹ đơn vị' },
  { id: 'PT_131', label: 'Thu nợ khách hàng theo hóa đơn (TK 131)', contra: '131', partnerReq: true, desc: 'Thu tiền khách hàng thanh toán công nợ' },
  { id: 'PT_STATION_SUBMIT', label: 'Thu nộp quỹ từ cửa hàng về Văn phòng', contra: '1111-CH01', partnerReq: false, desc: 'Nhận tiền bán hàng nộp quỹ từ cửa hàng' },
];

const CASH_PAYMENT_PRESETS = [
  { id: 'PC_NORMAL', label: 'Phiếu chi thường (Chi phí SXKD 641/642)', contra: '642', partnerReq: false, desc: 'Chi tiền mặt phục vụ hoạt động' },
  { id: 'PC_331', label: 'Trả nợ Nhà cung cấp theo hóa đơn (TK 331)', contra: '331', partnerReq: true, desc: 'Chi tiền mặt thanh toán công nợ NCC' },
  { id: 'PC_141', label: 'Tạm ứng nhân viên (TK 141)', contra: '141', partnerReq: true, desc: 'Chi tạm ứng cho nhân sự đi công tác / mua sắm' },
  { id: 'PC_333', label: 'Nộp thuế Nhà nước (TK 333)', contra: '3331', partnerReq: false, desc: 'Chi tiền mặt nộp ngân sách thuế' },
  { id: 'PC_338', label: 'Nộp BHXH / BHYT / BHTN (TK 338x)', contra: '3383', partnerReq: false, desc: 'Chi tiền mặt nộp bảo hiểm xã hội' },
  { id: 'PC_334', label: 'Trả lương nhân viên (TK 334)', contra: '334', partnerReq: false, desc: 'Chi tiền mặt thanh toán lương cho CBNV' },
];

const formatVND = (n) => Number(n || 0).toLocaleString('vi-VN');

function isCashAccount(code) {
  const c = String(code || '').trim();
  return c === '1111' || c.startsWith('1111-') || c.startsWith('1111.');
}

function normalizeStationSuffix(stationCode) {
  return String(stationCode || '')
    .trim()
    .replace(/^HSP-/i, '');
}

export default function CashFund({ setActiveTab }) {
  const { userProfile } = useAuth();
  const {
    stations = [],
    openingBalances = {},
    allJournalEntries = [],
    voucherVault = [],
    partners = [],
    creditCustomers = [],
    staffList = [],
    systemConfig,
    cashCountLogs = [],
    setCashCountLogs,
    cashDeposits = [],
    confirmCashDeposit,
    recordCashCount,
    loadMoreCashAndRequests,
    createCashOrBankVoucher,
    getStationSafeCash,
    isPeriodLocked,
  } = useData();
  const [processingDepositId, setProcessingDepositId] = useState(null);

  const roleCode = userProfile?.role_code || 'STATION_MGR';
  const isStationMgr = roleCode === 'STATION_MGR';
  const isAccountantOrDirector = roleCode === 'DIRECTOR' || roleCode === 'ACCOUNTANT';

  const nonCashThreshold = Number(systemConfig?.accountingTax?.nonCashPaymentThreshold ?? 5000000);

  // Danh sách két 1111 theo RBAC
  const authorizedSafes = useMemo(() => {
    const stationSafes = (Array.isArray(stations) ? stations : []).map((st) => {
      const rawCode = st.station_code || st.code || `CH0${st.id}`;
      const suffix = normalizeStationSuffix(rawCode);
      return {
        code: `1111-${suffix}`,
        stationCode: rawCode,
        stationId: st.id,
        label: `Két ${st.station_name || rawCode} (1111-${suffix})`,
        shortLabel: `1111-${suffix}`,
      };
    });

    if (isStationMgr) {
      const matched = stationSafes.filter(
        (sf) =>
          (userProfile?.station_id && String(sf.stationId) === String(userProfile.station_id)) ||
          (userProfile?.station_code &&
            normalizeStationSuffix(sf.stationCode) === normalizeStationSuffix(userProfile.station_code))
      );
      if (matched.length > 0) return matched;
      if (userProfile?.station_code) {
        const userSuffix = normalizeStationSuffix(userProfile.station_code);
        return [
          {
            code: `1111-${userSuffix}`,
            stationCode: userProfile.station_code,
            stationId: userProfile.station_id || null,
            label: `Két Trạm ${userSuffix} (1111-${userSuffix})`,
            shortLabel: `1111-${userSuffix}`,
          },
        ];
      }
      return [];
    }

    return [
      {
        code: '1111-VP',
        stationCode: 'VP',
        stationId: null,
        label: 'Quỹ Văn phòng (1111-VP)',
        shortLabel: '1111-VP',
      },
      ...stationSafes,
    ];
  }, [stations, isStationMgr, userProfile]);

  const authorizedSafeCodes = useMemo(() => new Set(authorizedSafes.map((s) => s.code)), [authorizedSafes]);

  // Kiểm tra 1 bút toán / chứng từ có thuộc phạm vi két 1111 của user hay không
  const isVoucherInScope = useMemo(() => {
    return (debitAcc, creditAcc, stationCode) => {
      const isDrCash = isCashAccount(debitAcc);
      const isCrCash = isCashAccount(creditAcc);
      if (!isDrCash && !isCrCash) return false;
      if (!isStationMgr) return true;

      const userSafe = authorizedSafes[0]?.code;
      const userStationCode = authorizedSafes[0]?.stationCode;
      if (debitAcc === userSafe || creditAcc === userSafe) return true;
      if ((debitAcc === '1111' || creditAcc === '1111') && stationCode === userStationCode) return true;
      return false;
    };
  }, [isStationMgr, authorizedSafes]);

  const [activeSubTab, setActiveSubTab] = useState('process'); // process | requests_advances | cash_vouchers | cash_count | cash_reports
  const [reportSubView, setReportSubView] = useState('S07_DN'); // DAILY_BALANCES | S07_DN | S03A1_DN | S03A2_DN
  const [selectedSafeFilter, setSelectedSafeFilter] = useState(() => authorizedSafes[0]?.code || 'ALL');
  React.useEffect(() => {
    if (authorizedSafes.length === 0) return;
    if (selectedSafeFilter !== 'ALL' && !authorizedSafeCodes.has(selectedSafeFilter)) {
      setSelectedSafeFilter(authorizedSafes[0].code);
    }
  }, [authorizedSafes, authorizedSafeCodes, selectedSafeFilter]);
  const [voucherSearch, setVoucherSearch] = useState('');
  const [previewVoucherData, setPreviewVoucherData] = useState(null);
  const [editVoucherTarget, setEditVoucherTarget] = useState(null);
  const [actionBanner, setActionBanner] = useState('');

  // State Modal lập Phiếu Thu / Chi
  const [voucherModal, setVoucherModal] = useState(null); // null | { voucher_type, presetId, ... }
  const [voucherError, setVoucherError] = useState('');
  const [isSavingVoucher, setIsSavingVoucher] = useState(false);

  // State Chốt 1 chạm Tiền mặt Khách lẻ & Vãng lai (131 KHACH_LE -> 1111-CHxx)
  const [retailSettleMonth, setRetailSettleMonth] = useState(() => getCurrentMonthVN());
  const [retailSettleSafeCode, setRetailSettleSafeCode] = useState(() => {
    const firstStationSafe = authorizedSafes.find((s) => s.stationId);
    return firstStationSafe?.code || authorizedSafes[0]?.code || '1111-VP';
  });
  const [isSettlingRetailCash, setIsSettlingRetailCash] = useState(false);

  React.useEffect(() => {
    if (authorizedSafes.length === 0) return;
    if (!authorizedSafeCodes.has(retailSettleSafeCode)) {
      const firstStationSafe = authorizedSafes.find((s) => s.stationId);
      setRetailSettleSafeCode(firstStationSafe?.code || authorizedSafes[0].code);
    }
  }, [authorizedSafes, authorizedSafeCodes, retailSettleSafeCode]);

  const retailPartnerRecord = useMemo(
    () =>
      (Array.isArray(partners) ? partners : []).find((p) => {
        const c = String(p?.partner_code || p?.code || '').trim().toUpperCase();
        return c === 'KHACH_LE' || c === 'KH-LE' || c === 'KH_LE';
      }) || null,
    [partners]
  );

  const retailSettleSafeObj = useMemo(
    () => authorizedSafes.find((s) => s.code === retailSettleSafeCode) || authorizedSafes[0] || null,
    [authorizedSafes, retailSettleSafeCode]
  );

  const retailSettlementStats = useMemo(() => {
    const { fromDate, toDate } = getMonthDateRange(retailSettleMonth);
    const stationCode =
      retailSettleSafeObj?.stationCode && retailSettleSafeObj.stationCode !== 'VP'
        ? retailSettleSafeObj.stationCode
        : 'ALL';
    const stats = computeRetail131CashSettlement({
      journalEntries: allJournalEntries,
      partners,
      fromDate,
      toDate,
      stationCode,
    });
    return { ...stats, fromDate, toDate, stationCode };
  }, [retailSettleMonth, retailSettleSafeObj, allJournalEntries, partners]);

  const handleOneClickSettleRetailCash = async () => {
    if (!isAccountantOrDirector || isSettlingRetailCash) return;
    const amount = Number(retailSettlementStats.remainingCashToSettle || 0);
    if (amount <= 0) {
      setActionBanner('Số dư TK 131 (KHACH_LE) trong kỳ đã chốt về 0 ₫, không còn phần tiền mặt treo.');
      setTimeout(() => setActionBanner(''), 4500);
      return;
    }
    if (!retailPartnerRecord?.id) {
      setActionBanner('error:Chưa tìm thấy đối tượng KHACH_LE trong danh mục đối tác. Hãy hạch toán hóa đơn bán lẻ trước.');
      return;
    }
    const today = getTodayVN();
    const settleDate = retailSettlementStats.toDate > today ? today : retailSettlementStats.toDate;
    if (isPeriodLocked(settleDate)) {
      setActionBanner(`error:Kỳ kế toán ngày ${settleDate} đã bị khóa sổ!`);
      return;
    }
    const targetSafe = retailSettleSafeObj;
    if (!targetSafe) {
      setActionBanner('error:Chưa chọn két tiền mặt nhận chốt.');
      return;
    }
    const [yyyy, mm] = String(retailSettleMonth || '').split('-');
    const ok = window.confirm(
      `Lập Phiếu Thu chốt tiền mặt khách lẻ & vãng lai tháng ${mm}/${yyyy}?\n` +
        `• Nợ ${targetSafe.code} / Có 131 (KHACH_LE): ${formatVND(amount)} ₫\n` +
        `• Ngày chứng từ: ${settleDate}\n` +
        `• Sau khi ghi sổ, số dư TK 131 (KHACH_LE) kỳ này sẽ cân về 0 ₫.`
    );
    if (!ok) return;

    setIsSettlingRetailCash(true);
    try {
      const res = await createCashOrBankVoucher(
        {
          voucher_type: 'PT',
          voucher_date: settleDate,
          station_id: targetSafe.stationCode || 'VP',
          partner_id: retailPartnerRecord.id,
          partner_name:
            retailPartnerRecord.partner_name ||
            retailPartnerRecord.name ||
            'Khách lẻ tại trạm (Tiền mặt / QR / POS)',
          reason: `Chốt thu tiền mặt khách lẻ & vãng lai tháng ${mm}/${yyyy} (${targetSafe.stationCode}) sau khi đối chiếu sao kê QR/POS`,
          debit_account: targetSafe.code,
          credit_account: '131',
          amount,
          source_ref_id: `RETAIL_131_SETTLE:${retailSettleMonth}:${targetSafe.stationCode}`,
        },
        userProfile
      );
      if (!res?.success) {
        setActionBanner(`error:${res?.error || 'Không thể lập phiếu thu chốt tiền mặt khách lẻ.'}`);
        return;
      }
      setActionBanner(
        `✓ Đã chốt ${formatVND(amount)} ₫ (${res.voucher_no}: Nợ ${targetSafe.code} / Có 131 KHACH_LE) — công nợ khách lẻ kỳ ${mm}/${yyyy} đã về 0 ₫!`
      );
      setTimeout(() => setActionBanner(''), 6000);
    } catch (err) {
      setActionBanner(`error:${err?.message || 'Lỗi khi lập phiếu thu chốt tiền mặt khách lẻ.'}`);
    } finally {
      setIsSettlingRetailCash(false);
    }
  };

  // State Tab Kiểm kê két sắt
  const [countSafeCode, setCountSafeCode] = useState(() => authorizedSafes[0]?.code || '1111-VP');
  const [countDate, setCountDate] = useState(() => getTodayVN());
  const [denomCounts, setDenomCounts] = useState(() =>
    DENOMINATIONS.reduce((acc, d) => ({ ...acc, [d]: 0 }), {})
  );
  const [countNotes, setCountNotes] = useState('');

  // Tổng hợp danh sách đối tác (Khách hàng / NCC / Nhân sự) để chọn bắt buộc cho 131/331/141
  const combinedPartners = useMemo(() => {
    const list = [];
    const seen = new Set();
    const pushItem = (name, taxCode, typeLabel) => {
      const cleanName = String(name || '').trim();
      if (!cleanName) return;
      const key = `${cleanName.toUpperCase()}_${taxCode || ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      list.push({ name: cleanName, taxCode: taxCode || '', typeLabel });
    };
    (partners || []).forEach((p) => pushItem(p.name || p.partner_name, p.tax_code, p.role_type || 'Đối tác'));
    (creditCustomers || []).forEach((c) => pushItem(c.company_name, c.tax_code, 'KH B2B'));
    (staffList || []).forEach((s) => pushItem(s.full_name, '', 'Nhân sự'));
    return list;
  }, [partners, creditCustomers, staffList]);

  // Danh sách chứng từ tiền mặt hợp nhất (voucherVault ưu tiên + allJournalEntries)
  const cashVouchersList = useMemo(() => {
    const vaultMap = new Map();
    (Array.isArray(voucherVault) ? voucherVault : []).forEach((v) => {
      if (!isVoucherInScope(v.debit_account, v.credit_account, v.station_id)) return;
      vaultMap.set(String(v.voucher_no || v.id).trim().toUpperCase(), {
        ...v,
        entry_date: v.voucher_date || getTodayVN(),
        description: v.reason,
        is_manual_voucher: v.source_ref_id ? v.source_ref_id === 'MANUAL_CASH' || String(v.source_ref_id).startsWith('REQ-') : false,
      });
    });

    const combined = [];
    const seenNos = new Set();

    (Array.isArray(allJournalEntries) ? allJournalEntries : []).forEach((je) => {
      if (!isVoucherInScope(je.debit_account, je.credit_account, je.station_code)) return;
      const vNoKey = String(je.voucher_no || je.id).trim().toUpperCase();
      const fromVault = vaultMap.get(vNoKey);
      const isReceipt = isCashAccount(je.debit_account);
      const inferredType = je.voucher_type || fromVault?.voucher_type || (isReceipt ? 'PT' : 'PC');
      const isAuto = je.is_auto !== false && je.source_module !== 'Quỹ Tiền mặt (1111)' && je.source_module !== 'Chuyển tiền nội bộ (1111/1121)';

      seenNos.add(vNoKey);
      combined.push({
        id: fromVault?.id || je.id,
        voucher_no: fromVault?.voucher_no || je.voucher_no || je.id,
        voucher_type: inferredType,
        voucher_date: fromVault?.voucher_date || je.entry_date || getTodayVN(),
        station_id: fromVault?.station_id || je.station_code || 'VP',
        partner_name: fromVault?.partner_name || je.partner_name || 'Giao dịch tiền mặt',
        partner_tax_code: fromVault?.partner_tax_code || '',
        partner_address: fromVault?.partner_address || '',
        reason: fromVault?.reason || je.description || '',
        debit_account: je.debit_account,
        credit_account: je.credit_account,
        amount: Number(je.amount || fromVault?.amount || 0),
        attached_image_urls: fromVault?.attached_image_urls || [],
        is_auto: isAuto,
        source_module: je.source_module || (isAuto ? 'Tự động từ phân hệ' : 'Quỹ Tiền mặt (1111)'),
      });
    });

    vaultMap.forEach((v, k) => {
      if (!seenNos.has(k)) {
        combined.push({
          ...v,
          is_auto: Boolean(v.source_ref_id && v.source_ref_id !== 'MANUAL_CASH'),
          source_module: 'Kho chứng từ',
        });
      }
    });

    return combined.sort((a, b) => String(b.voucher_date || '').localeCompare(String(a.voucher_date || '')));
  }, [voucherVault, allJournalEntries, isVoucherInScope]);

  const filteredCashVouchers = useMemo(() => {
    const q = voucherSearch.trim().toLowerCase();
    return cashVouchersList.filter((v) => {
      if (selectedSafeFilter && selectedSafeFilter !== 'ALL') {
        const stSuffix = normalizeStationSuffix(v.station_id);
        const safeSuffix = normalizeStationSuffix(selectedSafeFilter.replace(/^1111-?/i, ''));
        const matchSafe =
          v.debit_account === selectedSafeFilter ||
          v.credit_account === selectedSafeFilter ||
          ((v.debit_account === '1111' || v.credit_account === '1111') &&
            Boolean(stSuffix) &&
            stSuffix === safeSuffix);
        if (!matchSafe) return false;
      }
      if (q) {
        const text = `${v.voucher_no} ${v.partner_name} ${v.reason} ${v.debit_account} ${v.credit_account}`.toLowerCase();
        if (!text.includes(q)) return false;
      }
      return true;
    });
  }, [cashVouchersList, selectedSafeFilter, voucherSearch]);

  // Tính tồn từng két 1111 theo sổ sách
  const safeBalancesSummary = useMemo(() => {
    const accountsArr = Array.isArray(openingBalances?.accounts) ? openingBalances.accounts : [];
    return authorizedSafes.map((safe) => {
      const exactOpen = accountsArr
        .filter((a) => String(a?.account_code || a?.accountCode || '').trim() === safe.code)
        .reduce((s, a) => s + Number(a.opening_debit ?? a.debitOpening ?? 0) - Number(a.opening_credit ?? a.creditOpening ?? 0), 0);

      let totalIn = 0;
      let totalOut = 0;
      const safeStSuffix = normalizeStationSuffix(safe.stationCode);
      (Array.isArray(allJournalEntries) ? allJournalEntries : []).forEach((e) => {
        if (!e || e.is_cancelled) return;
        const st = String(e.doc_status || e.status || 'POSTED').toUpperCase();
        if (st === 'DRAFT' || st === 'PENDING' || st === 'VOIDED' || st === 'CANCELLED') return;
        const eStSuffix = normalizeStationSuffix(e.station_code || e.station_id);
        const matchesDr =
          e.debit_account === safe.code ||
          (e.debit_account === '1111' && Boolean(safeStSuffix) && Boolean(eStSuffix) && eStSuffix === safeStSuffix);
        const matchesCr =
          e.credit_account === safe.code ||
          (e.credit_account === '1111' && Boolean(safeStSuffix) && Boolean(eStSuffix) && eStSuffix === safeStSuffix);
        if (matchesDr) totalIn += Number(e.amount || 0);
        if (matchesCr) totalOut += Number(e.amount || 0);
      });

      const computedSafeObj =
        safe.stationId && typeof getStationSafeCash === 'function'
          ? getStationSafeCash(safe.stationId)
          : null;
      const operationalSafeVal =
        computedSafeObj && typeof computedSafeObj === 'object'
          ? Number(computedSafeObj.safeCash ?? 0)
          : Number(computedSafeObj ?? 0);
      const ledgerClosing = exactOpen + totalIn - totalOut;

      return {
        ...safe,
        opening: exactOpen,
        inAmount: totalIn,
        outAmount: totalOut,
        pendingDepositAmount: Number(computedSafeObj?.pendingDepositAmount ?? 0),
        confirmedDepositAmount: Number(computedSafeObj?.confirmedDepositAmount ?? 0),
        safeLimit: Number(computedSafeObj?.safeLimit ?? 60000000),
        operationalSafeCash: operationalSafeVal,
        closing: ledgerClosing,
      };
    });
  }, [authorizedSafes, openingBalances, allJournalEntries, getStationSafeCash]);

  // Tồn sổ sách cho két được chọn ở Tab Kiểm kê tại ngày countDate
  const activeCountBookBalance = useMemo(() => {
    const safeObj = authorizedSafes.find((s) => s.code === countSafeCode) || authorizedSafes[0];
    if (!safeObj) return 0;
    const accountsArr = Array.isArray(openingBalances?.accounts) ? openingBalances.accounts : [];
    const openBal = accountsArr
      .filter((a) => String(a?.account_code || a?.accountCode || '').trim() === safeObj.code)
      .reduce((s, a) => s + Number(a.opening_debit ?? a.debitOpening ?? 0) - Number(a.opening_credit ?? a.creditOpening ?? 0), 0);

    let netMoves = 0;
    const activeStSuffix = normalizeStationSuffix(safeObj.stationCode);
    (Array.isArray(allJournalEntries) ? allJournalEntries : []).forEach((e) => {
      if (!e || e.is_cancelled) return;
      const st = String(e.doc_status || e.status || 'POSTED').toUpperCase();
      if (st === 'DRAFT' || st === 'PENDING' || st === 'VOIDED' || st === 'CANCELLED') return;
      if (countDate && e.entry_date && e.entry_date > countDate) return;
      const eStSuffix = normalizeStationSuffix(e.station_code || e.station_id);
      const matchesDr =
        e.debit_account === safeObj.code ||
        (e.debit_account === '1111' && Boolean(activeStSuffix) && Boolean(eStSuffix) && eStSuffix === activeStSuffix);
      const matchesCr =
        e.credit_account === safeObj.code ||
        (e.credit_account === '1111' && Boolean(activeStSuffix) && Boolean(eStSuffix) && eStSuffix === activeStSuffix);
      if (matchesDr) netMoves += Number(e.amount || 0);
      if (matchesCr) netMoves -= Number(e.amount || 0);
    });
    return openBal + netMoves;
  }, [authorizedSafes, countSafeCode, openingBalances, allJournalEntries, countDate]);

  const actualCountedCash = useMemo(
    () => DENOMINATIONS.reduce((sum, val) => sum + val * Number(denomCounts[val] || 0), 0),
    [denomCounts]
  );

  const countDiffAmount = actualCountedCash - activeCountBookBalance;

  // Mở Modal Phiếu Thu / Chi theo nghiệp vụ
  const openCashVoucherModal = (voucherType, presetId = null, prefill = null) => {
    setVoucherError('');
    const presets = voucherType === 'PT' ? CASH_RECEIPT_PRESETS : CASH_PAYMENT_PRESETS;
    const preset = presets.find((p) => p.id === presetId) || presets[0];
    const defaultSafe = authorizedSafes[0]?.code || '1111-VP';

    setVoucherModal({
      voucher_type: voucherType,
      presetId: preset.id,
      voucher_date: prefill?.voucher_date || getTodayVN(),
      safe_account: prefill?.safe_account || defaultSafe,
      contra_account: prefill?.contra_account || preset.contra,
      partner_name: prefill?.partner_name || '',
      partner_tax_code: prefill?.partner_tax_code || '',
      amount: Number(prefill?.amount || 0),
      reason: prefill?.reason || preset.desc,
      attached_docs_count: prefill?.attached_docs_count || 1,
      attached_docs_note: prefill?.attached_docs_note || 'Chứng từ gốc đính kèm',
      attached_image_urls: prefill?.attached_image_urls || [],
      request_id: prefill?.request_id || null,
      is_tax_valid: prefill?.is_tax_valid !== undefined ? prefill.is_tax_valid : true,
    });
  };

  // Callback 1 chạm từ Tab Đề nghị & Tạm ứng (141)
  const handleCreateVoucherFromRequest = (req) => {
    const isAdvance = req.request_type === 'ADVANCE';
    const isSupplier = String(req.title || '').toLowerCase().includes('nhập') || String(req.title || '').toLowerCase().includes('ncc');
    const isPayroll = String(req.title || '').toLowerCase().includes('lương');
    const debitAcc = isAdvance ? '141' : isPayroll ? '334' : isSupplier ? '331' : req.station_id ? '641' : '642';
    const stationSafe = req.station_id
      ? authorizedSafes.find((s) => sameStationId(s.stationId, req.station_id))?.code
      : null;

    openCashVoucherModal('PC', isAdvance ? 'PC_141' : isSupplier ? 'PC_331' : 'PC_NORMAL', {
      voucher_date: getTodayVN(),
      safe_account: stationSafe || authorizedSafes[0]?.code || '1111-VP',
      contra_account: debitAcc,
      partner_name: req.beneficiary_info || req.requester_name || '',
      amount: Number(req.amount || 0),
      reason: `${req.title} (Theo đề nghị ${req.request_code})`,
      attached_docs_note: `Đề nghị ${req.request_code} đã duyệt`,
      attached_image_urls: req.attachment_url ? [req.attachment_url] : [],
      request_id: req.id,
      is_tax_valid: req.is_tax_valid !== undefined ? Boolean(req.is_tax_valid) : true,
    });
  };

  const handleSaveCashVoucher = async (e) => {
    e.preventDefault();
    if (!voucherModal || isSavingVoucher) return;
    setVoucherError('');

    const isReceipt = voucherModal.voucher_type === 'PT';
    const debitAcc = isReceipt ? voucherModal.safe_account : voucherModal.contra_account;
    const creditAcc = isReceipt ? voucherModal.contra_account : voucherModal.safe_account;

    const needsPartner =
      debitAcc.startsWith('131') ||
      debitAcc.startsWith('331') ||
      debitAcc.startsWith('141') ||
      creditAcc.startsWith('131') ||
      creditAcc.startsWith('331') ||
      creditAcc.startsWith('141');

    if (needsPartner && !String(voucherModal.partner_name || '').trim()) {
      setVoucherError('Bắt buộc chọn Đối tượng (Khách hàng / NCC / Nhân sự) khi hạch toán TK 131, 331 hoặc 141!');
      return;
    }

    if (Number(voucherModal.amount || 0) <= 0) {
      setVoucherError('Số tiền chứng từ phải lớn hơn 0!');
      return;
    }

    const safeObj = authorizedSafes.find((s) => s.code === voucherModal.safe_account);

    setIsSavingVoucher(true);
    let res = null;
    try {
      res = await createCashOrBankVoucher(
        {
          voucher_type: voucherModal.voucher_type,
          voucher_date: voucherModal.voucher_date,
          station_id: safeObj?.stationCode || 'VP',
          partner_name: voucherModal.partner_name || 'Khách hàng / Nội bộ',
          partner_tax_code: voucherModal.partner_tax_code || '',
          reason: voucherModal.reason,
          debit_account: debitAcc,
          credit_account: creditAcc,
          amount: voucherModal.amount,
          attached_docs_count: voucherModal.attached_docs_count,
          attached_docs_note: voucherModal.attached_docs_note,
          attached_image_urls: voucherModal.attached_image_urls,
          request_id: voucherModal.request_id,
          is_tax_valid: voucherModal.is_tax_valid,
          source_ref_id: voucherModal.request_id ? String(voucherModal.request_id) : 'MANUAL_CASH',
        },
        userProfile
      );
    } catch (err) {
      setVoucherError(err?.message || 'Lỗi hệ thống khi lưu chứng từ!');
      return;
    } finally {
      setIsSavingVoucher(false);
    }

    if (!res?.success) {
      setVoucherError(res?.error || 'Không thể lưu chứng từ!');
      return;
    }

    setActionBanner(`✓ Đã hạch toán & lưu ${res.voucher_no} vào Kho chứng từ và Sổ Quỹ S07-DN!`);
    setTimeout(() => setActionBanner(''), 5000);
    setVoucherModal(null);
    setActiveSubTab('cash_vouchers');
  };

  // Xử lý xác nhận / từ chối phiếu nộp tiền trạm (ACCOUNTANT / DIRECTOR)
  const handleStationDepositDecision = async (dep, decision) => {
    if (!isAccountantOrDirector || typeof confirmCashDeposit !== 'function') return;
    setProcessingDepositId(dep.id);
    try {
      await confirmCashDeposit({
        depositId: dep.id,
        expectedVersion: dep.version || 1,
        decision,
        confirmedAmount: decision === 'CONFIRMED' ? Number(dep.amount || 0) : null,
        destinationType: dep.destination_type || 'BANK',
        targetAccountCode: dep.target_account_code || dep.target_account || '1121.VCB',
        note: decision === 'REJECTED' ? 'Kế toán từ chối phiếu nộp tiền' : 'Đã khớp thu tiền từ trạm',
      });
      setActionBanner(
        decision === 'CONFIRMED'
          ? `✓ Đã xác nhận phiếu nộp tiền ${formatVND(dep.amount)} ₫ của trạm ${dep.station_code || ''}!`
          : `✓ Đã từ chối phiếu nộp tiền ${formatVND(dep.amount)} ₫.`
      );
      setTimeout(() => setActionBanner(''), 5000);
    } catch (err) {
      setActionBanner(`error:${err?.message || 'Lỗi xử lý phiếu nộp tiền!'}`);
    } finally {
      setProcessingDepositId(null);
    }
  };

  // Xử lý lập biên bản Kiểm kê két sắt (Supabase RPC record_cash_count_rpc + fallback Local)
  const handlePostCountDifference = async () => {
    if (isPeriodLocked(countDate)) {
      setActionBanner(`error:Kỳ kế toán ngày ${countDate} đã bị khóa sổ!`);
      return;
    }
    const safeObj = authorizedSafes.find((s) => s.code === countSafeCode) || authorizedSafes[0];
    if (!safeObj) return;
    const denominationsPayload = DENOMINATIONS.map((val) => ({
      value: val,
      qty: Number(denomCounts[val] || 0),
      total: val * Number(denomCounts[val] || 0),
    }));

    try {
      if (typeof recordCashCount === 'function') {
        await recordCashCount({
          station_id: safeObj.stationId ?? null,
          station_code: safeObj.stationCode,
          safe_account_code: safeObj.code,
          safe_account: safeObj.code,
          count_date: countDate,
          book_amount: activeCountBookBalance,
          actual_amount: actualCountedCash,
          diff_amount: countDiffAmount,
          denominations: denominationsPayload,
          note: countNotes || 'Kiểm kê định kỳ két sắt tiền mặt',
        });
      } else if (typeof setCashCountLogs === 'function') {
        setCashCountLogs((prev) => [
          {
            id: `kkq-${Date.now()}`,
            count_date: countDate,
            safe_account: safeObj.code,
            station_code: safeObj.stationCode,
            book_amount: activeCountBookBalance,
            actual_amount: actualCountedCash,
            diff_amount: countDiffAmount,
            denominations: denominationsPayload,
            note: countNotes || 'Kiểm kê định kỳ két sắt tiền mặt',
            created_by: userProfile?.full_name || 'Thủ quỹ',
            created_at: new Date().toISOString(),
          },
          ...(Array.isArray(prev) ? prev : []),
        ]);
      }
    } catch (err) {
      setActionBanner(`error:${err?.message || 'Không thể lưu biên bản kiểm kê két sắt!'}`);
      return;
    }

    if (countDiffAmount === 0) {
      setActionBanner(`✓ Quỹ ${safeObj.code} khớp tuyệt đối (${formatVND(actualCountedCash)} ₫). Đã lưu biên bản kiểm kê!`);
      setTimeout(() => setActionBanner(''), 5000);
      return;
    }

    if (isSupabaseMode()) {
      setActionBanner(
        `✓ Đã lưu biên bản kiểm kê ${safeObj.code} (chênh lệch ${countDiffAmount > 0 ? '+' : ''}${formatVND(countDiffAmount)} ₫) lên hệ thống!`
      );
      setTimeout(() => setActionBanner(''), 6000);
      return;
    }

    const isSurplus = countDiffAmount > 0;
    const res = await createCashOrBankVoucher(
      {
        voucher_type: isSurplus ? 'PT' : 'PC',
        voucher_date: countDate,
        station_id: safeObj.stationCode,
        partner_name: `Hội đồng Kiểm kê Quỹ (${safeObj.shortLabel})`,
        reason: isSurplus
          ? `Xử lý thừa quỹ tiền mặt khi kiểm kê ${safeObj.code} ngày ${countDate}`
          : `Xử lý thiếu quỹ tiền mặt khi kiểm kê ${safeObj.code} ngày ${countDate}`,
        debit_account: isSurplus ? safeObj.code : '1381',
        credit_account: isSurplus ? '3381' : safeObj.code,
        amount: Math.abs(countDiffAmount),
      },
      userProfile
    );

    if (res?.success) {
      setActionBanner(
        `✓ Đã hạch toán chênh lệch kiểm kê (${isSurplus ? `Nợ ${safeObj.code} / Có 3381` : `Nợ 1381 / Có ${safeObj.code}`}) chứng từ ${res.voucher_no}!`
      );
      setTimeout(() => setActionBanner(''), 6000);
    }
  };

  // Dữ liệu sổ quỹ báo cáo Tab 5
  const cashReportData = useMemo(() => {
    const safeFilter = selectedSafeFilter && selectedSafeFilter !== 'ALL' ? selectedSafeFilter : null;
    const matchingAccounts = safeFilter ? [safeFilter] : [...authorizedSafeCodes];
    const openBal = (Array.isArray(openingBalances?.accounts) ? openingBalances.accounts : [])
      .filter((a) => matchingAccounts.includes(String(a.account_code || a.accountCode || '').trim()))
      .reduce((s, a) => s + Number(a.opening_debit ?? a.debitOpening ?? 0) - Number(a.opening_credit ?? a.creditOpening ?? 0), 0);

    let running = openBal;
    const s07Rows = [];
    const s03a1Rows = [];
    const s03a2Rows = [];

    const safeFilterSuffix = safeFilter ? normalizeStationSuffix(safeFilter.replace(/^1111-?/i, '')) : '';
    const matchesSafeSide = (acc, stationRef) => {
      if (!safeFilter) return isCashAccount(acc);
      if (acc === safeFilter) return true;
      if (acc === '1111' && Boolean(safeFilterSuffix)) {
        const s = normalizeStationSuffix(stationRef);
        return Boolean(s) && s === safeFilterSuffix;
      }
      return false;
    };

    const chronological = [...cashVouchersList]
      .filter((v) => {
        if (!safeFilter) return true;
        return matchesSafeSide(v.debit_account, v.station_id) || matchesSafeSide(v.credit_account, v.station_id);
      })
      .sort((a, b) => String(a.voucher_date || '').localeCompare(String(b.voucher_date || '')));

    chronological.forEach((v) => {
      const amt = Number(v.amount || 0);
      const isInSide = matchesSafeSide(v.debit_account, v.station_id);
      const isOutSide = matchesSafeSide(v.credit_account, v.station_id);
      const inAmt = isInSide ? amt : 0;
      const outAmt = isOutSide ? amt : 0;
      const isReceipt = isInSide && !isOutSide;
      running = running + inAmt - outAmt;

      const row = {
        ...v,
        contra: isInSide && isOutSide ? `${v.debit_account} ↔ ${v.credit_account}` : isInSide ? v.credit_account : v.debit_account,
        inAmount: inAmt,
        outAmount: outAmt,
        runningBalance: running,
      };
      s07Rows.push(row);
      if (isInSide) s03a1Rows.push(row);
      if (isOutSide) s03a2Rows.push(row);
    });

    return { openBal, closingBal: running, s07Rows, s03a1Rows, s03a2Rows };
  }, [cashVouchersList, selectedSafeFilter, authorizedSafeCodes, openingBalances]);

  const totalCashOnHand = safeBalancesSummary.reduce((s, sf) => s + Number(sf.closing || 0), 0);

  const flowNodes = [
    {
      id: 'req',
      label: 'Đề nghị chi / Tạm ứng (141)',
      sublabel: 'Lập đề xuất, duyệt 2 cấp & chi quỹ 1 chạm',
      icon: 'ph ph-signature',
      accentClass: 'bg-amber-50 text-amber-600',
      onClick: () => setActiveSubTab('requests_advances'),
    },
    {
      id: 'receipt',
      label: 'Thu tiền mặt (Phiếu thu)',
      sublabel: 'Thu khác, thu nợ KH (131), thu nộp quỹ trạm',
      icon: 'ph ph-arrow-down-left',
      accentClass: 'bg-emerald-50 text-emerald-600',
      menuItems: [
        {
          id: 'pt-normal',
          label: 'Phiếu thu thường',
          desc: 'Thu bổ sung / Thu nhập khác (711, 1388)',
          icon: 'ph ph-receipt',
          badge: '01-TT',
          onClick: () => openCashVoucherModal('PT', 'PT_NORMAL'),
        },
        {
          id: 'pt-131',
          label: 'Thu nợ khách hàng theo hóa đơn (131)',
          desc: 'Bắt buộc chọn khách hàng B2B đối trừ công nợ',
          icon: 'ph ph-users',
          badge: '131',
          onClick: () => openCashVoucherModal('PT', 'PT_131'),
        },
        ...(!isStationMgr
          ? [
              {
                id: 'pt-station',
                label: 'Thu nộp quỹ từ cửa hàng về VP',
                desc: 'Chuyển tiền từ két trạm 1111-CHxx về 1111-VP',
                icon: 'ph ph-storefront',
                badge: '1111-CH',
                onClick: () => openCashVoucherModal('PT', 'PT_STATION_SUBMIT'),
              },
            ]
          : []),
      ],
    },
    {
      id: 'payment',
      label: 'Chi tiền mặt (Phiếu chi)',
      sublabel: 'Chi phí, trả NCC (331), tạm ứng (141), thuế/lương',
      icon: 'ph ph-arrow-up-right',
      accentClass: 'bg-rose-50 text-rose-600',
      menuItems: CASH_PAYMENT_PRESETS.map((p) => ({
        id: p.id,
        label: p.label,
        desc: p.desc,
        icon: 'ph ph-money',
        badge: p.contra,
        onClick: () => openCashVoucherModal('PC', p.id),
      })),
    },
    {
      id: 'count',
      label: 'Kiểm kê két sắt đa trạm',
      sublabel: 'Đếm tờ mệnh giá, đối chiếu S07-DN & xử lý 3381/1381',
      icon: 'ph ph-vault',
      accentClass: 'bg-[var(--teal-soft)] text-[var(--teal)]',
      onClick: () => setActiveSubTab('cash_count'),
    },
  ];

  const quickReports = [
    {
      id: 'daily_safes',
      label: 'Bảng kê số dư két theo ngày',
      code: '1111',
      icon: 'ph ph-coins',
      onClick: () => {
        setReportSubView('DAILY_BALANCES');
        setActiveSubTab('cash_reports');
      },
    },
    {
      id: 's07_dn',
      label: 'Sổ quỹ tiền mặt',
      code: 'S07-DN',
      icon: 'ph ph-book-open',
      onClick: () => {
        setReportSubView('S07_DN');
        setActiveSubTab('cash_reports');
      },
    },
    {
      id: 's03a1_dn',
      label: 'Sổ nhật ký thu tiền',
      code: 'S03a1-DN',
      icon: 'ph ph-arrow-circle-down',
      onClick: () => {
        setReportSubView('S03A1_DN');
        setActiveSubTab('cash_reports');
      },
    },
    {
      id: 's03a2_dn',
      label: 'Sổ nhật ký chi tiền',
      code: 'S03a2-DN',
      icon: 'ph ph-arrow-circle-up',
      onClick: () => {
        setReportSubView('S03A2_DN');
        setActiveSubTab('cash_reports');
      },
    },
    ...(isAccountantOrDirector
      ? [
          {
            id: 'cash_forecast',
            label: 'Dự báo dòng tiền hợp nhất',
            code: '14 ngày',
            icon: 'ph ph-chart-line',
            onClick: () => setActiveTab && setActiveTab('treasury_loans'),
          },
        ]
      : []),
  ];

  const bottomShortcuts = [
    ...(isAccountantOrDirector
      ? [
          {
            id: 'sc-customers',
            label: 'Khách hàng B2B',
            icon: 'ph ph-address-book',
            onClick: () => setActiveTab && setActiveTab('customer_directory'),
          },
          {
            id: 'sc-staff',
            label: 'Nhân viên & Lương',
            icon: 'ph ph-users',
            onClick: () => setActiveTab && setActiveTab('hr_payroll'),
          },
          {
            id: 'sc-settings',
            label: 'Tùy chọn Quỹ & Ngưỡng',
            icon: 'ph ph-sliders',
            onClick: () => setActiveTab && setActiveTab('settings'),
          },
        ]
      : []),
    {
      id: 'sc-vouchers',
      label: 'Sổ chứng từ 1111',
      icon: 'ph ph-files',
      onClick: () => setActiveSubTab('cash_vouchers'),
    },
  ];

  const tabs = [
    { id: 'process', label: 'Quy trình', icon: 'ph ph-flow-arrow' },
    { id: 'requests_advances', label: 'Đề nghị & Tạm ứng (141)', icon: 'ph ph-signature' },
    { id: 'cash_vouchers', label: 'Thu, chi tiền mặt', icon: 'ph ph-arrows-left-right', badge: cashVouchersList.length },
    { id: 'cash_count', label: 'Kiểm kê két sắt', icon: 'ph ph-vault' },
    { id: 'cash_reports', label: 'Báo cáo quỹ', icon: 'ph ph-file-text' },
  ];

  const showNonCashAlert =
    voucherModal &&
    voucherModal.voucher_type === 'PC' &&
    Number(voucherModal.amount || 0) >= nonCashThreshold;

  const isPartnerRequiredForModal =
    voucherModal &&
    (String(voucherModal.contra_account || '').startsWith('131') ||
      String(voucherModal.contra_account || '').startsWith('331') ||
      String(voucherModal.contra_account || '').startsWith('141'));

  if (roleCode === 'SALES') {
    return (
      <div className="bg-white rounded-[var(--radius-lg)] border border-rose-200 p-8 text-center max-w-lg mx-auto my-12">
        <div className="w-12 h-12 rounded-[var(--radius-lg)] bg-rose-50 text-rose-600 flex items-center justify-center mx-auto mb-3 text-2xl">
          <i className="ph ph-shield-warning" />
        </div>
        <h2 className="text-base font-bold text-slate-900">Không có quyền truy cập Quỹ Tiền Mặt</h2>
        <p className="text-xs text-slate-500 mt-1">
          Vai trò Kinh doanh (SALES) bị khóa truy cập phân hệ Quỹ & Ngân hàng theo quy chế kiểm soát nội bộ.
        </p>
      </div>
    );
  }

  return (
    <>
      <ErpProcessHub
        title="Quỹ Tiền Mặt"
        headerBadge={
          <span className="px-2.5 py-0.5 rounded-[var(--radius-sm)] text-xs font-bold bg-[#E8F7F4] text-[#0D9488] tabular-nums">
            Tổng tồn {isStationMgr ? authorizedSafes[0]?.shortLabel : 'các két'}: {formatVND(totalCashOnHand)} ₫
          </span>
        }
        headerRight={
          <>
            <button
              type="button"
              onClick={() => openCashVoucherModal('PT', 'PT_NORMAL')}
              className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <i className="ph ph-plus" /> Lập Phiếu Thu
            </button>
            <button
              type="button"
              onClick={() => openCashVoucherModal('PC', 'PC_NORMAL')}
              className="px-3.5 py-2 bg-[#0F294A] hover:bg-[#12355B] text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <i className="ph ph-minus" /> Lập Phiếu Chi
            </button>
          </>
        }
        tabs={tabs}
        activeTab={activeSubTab}
        onTabChange={setActiveSubTab}
        flowNodes={flowNodes}
        quickReports={quickReports}
        bottomShortcuts={bottomShortcuts}
        processNotice={
          actionBanner && (
            <div
              className={`p-3.5 rounded-[var(--radius-lg)] border text-xs font-semibold flex items-center gap-2 ${
                actionBanner.startsWith('error:')
                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              <i className={`ph ${actionBanner.startsWith('error:') ? 'ph-warning-circle' : 'ph-check-circle'} text-base`} />
              <span>{actionBanner.replace(/^error:/, '')}</span>
            </div>
          )
        }
      >
        {actionBanner && (
          <div
            className={`p-3.5 rounded-[var(--radius-lg)] border text-xs font-semibold flex items-center gap-2 ${
              actionBanner.startsWith('error:')
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            }`}
          >
            <i className={`ph ${actionBanner.startsWith('error:') ? 'ph-warning-circle' : 'ph-check-circle'} text-base`} />
            <span>{actionBanner.replace(/^error:/, '')}</span>
          </div>
        )}

        {/* TAB 2: ĐỀ NGHỊ & TẠM ỨNG (141) */}
        {activeSubTab === 'requests_advances' && (
          <Requests
            embedded
            onCreateVoucherFromRequest={isAccountantOrDirector ? handleCreateVoucherFromRequest : null}
          />
        )}

        {/* TAB 3: THU, CHI TIỀN MẶT & PHIẾU NỘP TIỀN TRẠM */}
        {activeSubTab === 'cash_vouchers' && (
          <div className="space-y-4">
            {/* Khối 1 chạm: Chốt thu Tiền mặt Khách lẻ & Vãng lai (131 KHACH_LE -> 1111-CHxx) */}
            {isAccountantOrDirector && (
              <div className="bg-white rounded-2xl shadow-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 p-5 space-y-3.5">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Chốt thu Tiền mặt Khách lẻ &amp; Vãng lai (TK 131 KHACH_LE → 1111)
                    </h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Sau khi đã duyệt Sao kê ngân hàng (thu QR/POS), phần còn lại trên bể chung{' '}
                      <span className="font-mono font-semibold text-slate-700">131 (KHACH_LE)</span> chính là tiền mặt thực thu trong kỳ.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="month"
                      value={retailSettleMonth}
                      onChange={(e) => setRetailSettleMonth(e.target.value)}
                      className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-800 bg-white"
                    />
                    <select
                      value={retailSettleSafeCode}
                      onChange={(e) => setRetailSettleSafeCode(e.target.value)}
                      className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 bg-white"
                    >
                      {authorizedSafes.map((sf) => (
                        <option key={sf.code} value={sf.code}>
                          {sf.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={isSettlingRetailCash || retailSettlementStats.remainingCashToSettle <= 0}
                      onClick={handleOneClickSettleRetailCash}
                      className="px-3.5 py-1.5 rounded-xl text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-45 transition cursor-pointer"
                    >
                      {isSettlingRetailCash
                        ? 'Đang ghi sổ...'
                        : 'Chốt tiền mặt kỳ này (1 chạm)'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                  <div className="rounded-xl bg-slate-50 px-3.5 py-2.5 border border-slate-100">
                    <div className="text-[11px] text-slate-500">Tổng bán lẻ &amp; vãng lai (Nợ 131)</div>
                    <div className="text-sm font-bold text-slate-900 tabular-nums mt-0.5">
                      {formatVND(retailSettlementStats.debit131)} ₫
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-50 px-3.5 py-2.5 border border-slate-100">
                    <div className="text-[11px] text-slate-500">Đã thu QR / POS qua NH (1121)</div>
                    <div className="text-sm font-bold text-blue-700 tabular-nums mt-0.5">
                      -{formatVND(retailSettlementStats.credit131Bank)} ₫
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-50 px-3.5 py-2.5 border border-slate-100">
                    <div className="text-[11px] text-slate-500">Tiền mặt đã chốt trước (1111)</div>
                    <div className="text-sm font-bold text-slate-700 tabular-nums mt-0.5">
                      -{formatVND(retailSettlementStats.credit131CashSettled)} ₫
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#E8F7F4] px-3.5 py-2.5 border border-teal-200/70">
                    <div className="text-[11px] text-teal-800 font-medium">
                      Tiền mặt còn lại cần chốt
                    </div>
                    <div
                      className={`text-sm font-bold tabular-nums mt-0.5 ${
                        retailSettlementStats.remainingCashToSettle > 0
                          ? 'text-teal-900'
                          : 'text-emerald-700'
                      }`}
                    >
                      {retailSettlementStats.remainingCashToSettle > 0
                        ? `${formatVND(retailSettlementStats.remainingCashToSettle)} ₫`
                        : '0 ₫ (Đã cân sạch)'}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Bảng Phiếu Nộp Tiền Trạm (cash_deposits — Supabase Single Source of Truth) */}
            <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100/80 overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-slate-900">
                    Phiếu nộp tiền từ Két Trạm về Ngân hàng / Quỹ VP ({(cashDeposits || []).length})
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Tiền chờ xác nhận (PENDING_CONFIRM) vẫn nằm trên két trạm cho tới khi Kế toán/Giám đốc xác nhận.
                  </p>
                </div>
                {isSupabaseMode() && typeof loadMoreCashAndRequests === 'function' && (cashDeposits || []).length > 0 && (
                  <button
                    type="button"
                    onClick={() => loadMoreCashAndRequests()}
                    className="px-2.5 py-1 rounded text-[11px] font-semibold border border-slate-200 hover:bg-slate-50 text-slate-600"
                  >
                    Tải thêm lịch sử cũ
                  </button>
                )}
              </div>
              {(cashDeposits || []).length === 0 ? (
                <div className="px-5 py-4 text-xs text-slate-400 text-center">
                  Chưa có phiếu nộp tiền trạm nào trong kỳ.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50/80 text-[11px] text-slate-500 border-b border-slate-100">
                      <tr>
                        <th className="px-4 py-2">Ngày / Trạm</th>
                        <th className="px-4 py-2">Người nộp</th>
                        <th className="px-4 py-2">Đích nhận</th>
                        <th className="px-4 py-2 text-right">Số tiền</th>
                        <th className="px-4 py-2">Trạng thái</th>
                        <th className="px-4 py-2 text-right">Chứng từ & Thao tác</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(cashDeposits || []).slice(0, 30).map((dep) => {
                        const isPending = dep.status === 'PENDING_CONFIRM';
                        const isConfirmed = dep.status === 'CONFIRMED';
                        return (
                          <tr key={dep.id} className="hover:bg-slate-50/50">
                            <td className="px-4 py-2.5">
                              <div className="font-semibold text-slate-800">{dep.deposit_date || dep.deposited_at}</div>
                              <div className="text-[11px] font-mono text-teal-700">{dep.station_code || 'TRẠM'}</div>
                            </td>
                            <td className="px-4 py-2.5 text-slate-700">{dep.depositor_name || '—'}</td>
                            <td className="px-4 py-2.5">
                              <span className="font-mono text-[11px] font-semibold text-slate-700">
                                {dep.target_account_code || dep.target_account || '1121.VCB'}
                              </span>
                              <div className="text-[10px] text-slate-400">
                                {dep.destination_type === 'OFFICE_CASH' ? 'Quỹ Văn phòng' : 'Ngân hàng'}
                              </div>
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                              {formatVND(dep.confirmed_amount ?? dep.amount)} ₫
                            </td>
                            <td className="px-4 py-2.5">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold ${
                                  isConfirmed
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : isPending
                                    ? 'bg-amber-50 text-amber-700'
                                    : 'bg-rose-50 text-rose-700'
                                }`}
                              >
                                {isConfirmed ? 'Đã xác nhận' : isPending ? 'Chờ xác nhận' : 'Từ chối'}
                              </span>
                            </td>
                            <td className="px-4 py-2.5">
                              <div className="flex items-center justify-end gap-1.5 flex-wrap">
                                {dep.receipt_photo_path && (
                                  <PrivateAttachmentPreview
                                    storagePath={dep.receipt_photo_path}
                                    label="Biên lai"
                                    compact
                                  />
                                )}
                                {isAccountantOrDirector && isPending && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={processingDepositId === dep.id}
                                      onClick={() => handleStationDepositDecision(dep, 'CONFIRMED')}
                                      className="px-2.5 py-1 rounded text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
                                    >
                                      Xác nhận
                                    </button>
                                    <button
                                      type="button"
                                      disabled={processingDepositId === dep.id}
                                      onClick={() => handleStationDepositDecision(dep, 'REJECTED')}
                                      className="px-2 py-1 rounded text-[11px] font-semibold border border-rose-200 text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                                    >
                                      Từ chối
                                    </button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Thanh lọc két & tìm kiếm */}
            <div className="bg-white rounded-[var(--radius-lg)] px-5 py-3-[0_2px_10px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {!isStationMgr && (
                  <button
                    type="button"
                    onClick={() => setSelectedSafeFilter('ALL')}
                    className={`px-3 py-1.5 rounded-[var(--radius-md)] text-xs font-semibold transition-colors ${
                      selectedSafeFilter === 'ALL'
                        ? 'bg-[#E8F7F4] text-[#0D9488]'
                        : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    Tất cả két ({authorizedSafes.length})
                  </button>
                )}
                {authorizedSafes.map((sf) => (
                  <button
                    key={sf.code}
                    type="button"
                    onClick={() => setSelectedSafeFilter(sf.code)}
                    className={`px-3 py-1.5 rounded-[var(--radius-md)] text-xs font-semibold transition-colors ${
                      selectedSafeFilter === sf.code
                        ? 'bg-[#E8F7F4] text-[#0D9488]'
                        : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {sf.shortLabel}
                  </button>
                ))}
              </div>

              <div className="relative w-full sm:w-64">
                <i className="ph ph-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-xs" />
                <input
                  type="text"
                  value={voucherSearch}
                  onChange={(e) => setVoucherSearch(e.target.value)}
                  placeholder="Tìm số phiếu, đối tác, lý do..."
                  className="w-full pl-8 pr-3 py-1.5 bg-[#F4FAF9] border border-slate-200/80 rounded-[var(--radius-md)] text-xs focus:bg-white focus:outline-none focus:border-teal-500"
                />
              </div>
            </div>

            {/* Bảng chứng từ 1111 */}
            <div className="bg-white rounded-[var(--radius-lg)]-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="text-slate-400 font-medium border-b border-slate-100">
                      <th className="p-3.5">Ngày</th>
                      <th className="p-3.5">Số chứng từ</th>
                      <th className="p-3.5">Nguồn</th>
                      <th className="p-3.5">Đối tượng</th>
                      <th className="p-3.5">Diễn giải</th>
                      <th className="p-3.5">Định khoản</th>
                      <th className="p-3.5 text-right">Số tiền (VNĐ)</th>
                      <th className="p-3.5 text-center">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredCashVouchers.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="p-8 text-center text-slate-400">
                          Chưa có chứng từ thu/chi tiền mặt nào trong phạm vi đã chọn.
                        </td>
                      </tr>
                    ) : (
                      filteredCashVouchers.map((v) => {
                        const isReceipt = isCashAccount(v.debit_account);
                        return (
                          <tr key={`${v.voucher_no}_${v.id}`} className="hover:bg-slate-50/70">
                            <td className="p-3.5 font-mono text-slate-600 whitespace-nowrap">{v.voucher_date}</td>
                            <td className="p-3.5 font-mono font-bold text-slate-900 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => setEditVoucherTarget({ id: v.voucher_id || null, no: v.voucher_no })}
                                title="Bấm để Xem / Bỏ ghi / Sửa chứng từ kiểu MISA"
                                className={`hover:underline cursor-pointer ${isReceipt ? 'text-emerald-700' : 'text-rose-700'}`}
                              >
                                {v.voucher_no}
                              </button>
                            </td>
                            <td className="p-3.5 whitespace-nowrap">
                              {v.is_auto ? (
                                <span
                                  className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-[var(--teal-soft)] text-[var(--teal)]"
                                  title={`Chứng từ tự động (${v.source_module}) — Khóa sửa trực tiếp để chống lệch`}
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
                            <td
                              className={`p-3.5 text-right tabular-nums font-mono font-bold whitespace-nowrap ${
                                isReceipt ? 'text-emerald-700' : 'text-rose-700'
                              }`}
                            >
                              {isReceipt ? '+' : '-'}{formatVND(v.amount)}
                            </td>
                            <td className="p-3.5 text-center whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setEditVoucherTarget({ id: v.voucher_id || null, no: v.voucher_no })}
                                  className="px-2 py-1 rounded-lg bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200/70 font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                  title="Xem, Bỏ ghi & Sửa chứng từ chuẩn MISA"
                                >
                                  <i className="ph ph-pencil-simple" /> Sửa
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPreviewVoucherData(v)}
                                  className="px-2 py-1 rounded-lg bg-slate-50 hover:bg-[#E8F7F4] text-slate-700 hover:text-[#0D9488] font-semibold text-[11px] inline-flex items-center gap-1 transition-colors cursor-pointer"
                                  title="Xem & In mẫu A4 pháp lý"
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

        {/* TAB 4: KIỂM KÊ KÉT SẮT ĐA TRẠM */}
        {activeSubTab === 'cash_count' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Bảng nhập số lượng tờ mệnh giá */}
            <div className="lg:col-span-7 bg-white rounded-[var(--radius-lg)] p-5-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
                <h2 className="text-sm font-bold text-slate-900">Bảng Kiểm Kê Tiền Mặt Theo Mệnh Giá</h2>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <select
                    value={countSafeCode}
                    onChange={(e) => setCountSafeCode(e.target.value)}
                    disabled={isStationMgr && authorizedSafes.length <= 1}
                    className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold text-slate-800"
                  >
                    {authorizedSafes.map((sf) => (
                      <option key={sf.code} value={sf.code}>
                        {sf.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="date"
                    value={countDate}
                    onChange={(e) => setCountDate(e.target.value)}
                    className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-slate-800"
                  />
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="text-slate-400 font-medium border-b border-slate-100">
                      <th className="py-2.5 px-2 text-left">Mệnh giá (VNĐ)</th>
                      <th className="py-2.5 px-2 text-right">Số tờ thực tế</th>
                      <th className="py-2.5 px-2 text-right">Thành tiền (VNĐ)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {DENOMINATIONS.map((denom) => {
                      const qty = Number(denomCounts[denom] || 0);
                      return (
                        <tr key={denom} className="hover:bg-slate-50/70">
                          <td className="py-2 px-2 font-mono font-bold text-slate-800 tabular-nums">
                            {formatVND(denom)} ₫
                          </td>
                          <td className="py-2 px-2 text-right">
                            <CurrencyInput
                              min={0}
                              value={qty}
                              onChange={(val) => setDenomCounts((prev) => ({ ...prev, [denom]: Math.max(0, Math.round(val)) }))}
                              className="w-28 px-2.5 py-1 bg-slate-50 border border-slate-200 rounded-lg font-mono font-bold text-slate-900 focus:bg-white focus:border-teal-500"
                            />
                          </td>
                          <td className="py-2 px-2 text-right font-mono font-bold text-slate-900 tabular-nums">
                            {formatVND(denom * qty)} ₫
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Cột phải: Kết quả đối chiếu S07-DN & Nút xử lý chênh lệch / In A4 */}
            <div className="lg:col-span-5 space-y-4">
              <div className="bg-white rounded-[var(--radius-lg)] p-5-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 space-y-4">
                <h3 className="text-sm font-bold text-slate-900">Đối Chiếu Sổ Quỹ (S07-DN)</h3>

                <div className="space-y-2.5 text-xs">
                  <div className="flex items-center justify-between p-3 rounded-[var(--radius-md)] bg-slate-50">
                    <span className="text-slate-600 font-medium">Tồn sổ sách S07-DN ({countSafeCode}):</span>
                    <span className="font-mono font-bold text-slate-900 text-sm tabular-nums">
                      {formatVND(activeCountBookBalance)} ₫
                    </span>
                  </div>
                  <div className="flex items-center justify-between p-3 rounded-[var(--radius-md)] bg-[#E8F7F4]/70">
                    <span className="text-teal-800 font-semibold">Thực tế kiểm kê:</span>
                    <span className="font-mono font-bold text-[#0D9488] text-base tabular-nums">
                      {formatVND(actualCountedCash)} ₫
                    </span>
                  </div>
                  <div
                    className={`flex items-center justify-between p-3 rounded-[var(--radius-md)] border ${
                      countDiffAmount === 0
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : countDiffAmount > 0
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : 'bg-rose-50 border-rose-200 text-rose-900'
                    }`}
                  >
                    <span className="font-bold">
                      {countDiffAmount === 0
                        ? '✓ Khớp tuyệt đối'
                        : countDiffAmount > 0
                        ? 'Thừa quỹ (Nợ 1111 / Có 3381):'
                        : 'Thiếu quỹ (Nợ 1381 / Có 1111):'}
                    </span>
                    <span className="font-mono font-bold text-sm tabular-nums">
                      {countDiffAmount > 0 ? '+' : ''}{formatVND(countDiffAmount)} ₫
                    </span>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Ghi chú kiểm kê</label>
                  <input
                    type="text"
                    value={countNotes}
                    onChange={(e) => setCountNotes(e.target.value)}
                    placeholder="VD: Kiểm kê quỹ cuối ngày..."
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={handlePostCountDifference}
                    className="px-4 py-2.5 bg-[#0F294A] hover:bg-[#12355B] text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <i className="ph ph-scales" />
                    <span>{countDiffAmount === 0 ? 'Lưu biên bản khớp quỹ' : 'Lập bút toán xử lý chênh lệch'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setPreviewVoucherData({
                        voucher_no: `KKQ-${countDate.replace(/-/g, '').slice(2)}`,
                        voucher_type: 'KKQ',
                        voucher_date: countDate,
                        station_id: countSafeCode.replace('1111-', ''),
                        cash_account: countSafeCode,
                        book_amount: activeCountBookBalance,
                        actual_amount: actualCountedCash,
                        diff_amount: countDiffAmount,
                        denominations: DENOMINATIONS.map((val) => ({
                          value: val,
                          qty: Number(denomCounts[val] || 0),
                          total: val * Number(denomCounts[val] || 0),
                        })),
                        created_by: userProfile?.full_name || '',
                      })
                    }
                    className="px-4 py-2.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-[var(--radius-md)] text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <i className="ph ph-printer text-teal-600" />
                    <span>In Biên bản Kiểm kê Quỹ A4</span>
                  </button>
                </div>
              </div>

              {Array.isArray(cashCountLogs) && cashCountLogs.length > 0 && (
                <div className="bg-white rounded-[var(--radius-lg)] p-4-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 space-y-2">
                  <h4 className="text-xs font-bold  tracking-wider text-slate-400">
                    Lịch sử kiểm kê gần đây ({cashCountLogs.length})
                  </h4>
                  <div className="divide-y divide-slate-100 text-xs max-h-52 overflow-y-auto">
                    {cashCountLogs.slice(0, 8).map((log) => (
                      <div key={log.id} className="py-2 flex items-center justify-between gap-2">
                        <div>
                          <div className="font-semibold text-slate-800">
                            {log.safe_account || log.safe_account_code} • {log.count_date}
                          </div>
                          <div className="text-[11px] text-slate-400">{log.note}</div>
                          {log.photo_path && (
                            <div className="mt-1">
                              <PrivateAttachmentPreview storagePath={log.photo_path} label="Ảnh kiểm kê" compact />
                            </div>
                          )}
                        </div>
                        <div className="text-right font-mono tabular-nums">
                          <div className="font-bold text-slate-900">{formatVND(log.actual_amount)} ₫</div>
                          <div className={`text-[11px] font-semibold ${log.diff_amount === 0 ? 'text-emerald-600' : 'text-amber-700'}`}>
                            Lệch: {log.diff_amount > 0 ? '+' : ''}{formatVND(log.diff_amount)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 5: BÁO CÁO QUỸ */}
        {activeSubTab === 'cash_reports' && (
          <div className="space-y-4">
            <div className="bg-white rounded-[var(--radius-lg)] px-4 py-2.5-[0_2px_10px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 flex flex-wrap items-center justify-between gap-3">
              <div className="bg-slate-100/80 p-1 rounded-[var(--radius-md)] inline-flex flex-wrap gap-1">
                {[
                  { id: 'DAILY_BALANCES', label: 'Số dư từng két' },
                  { id: 'S07_DN', label: 'S07-DN: Sổ quỹ' },
                  { id: 'S03A1_DN', label: 'S03a1-DN: Nhật ký Thu' },
                  { id: 'S03A2_DN', label: 'S03a2-DN: Nhật ký Chi' },
                ].map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setReportSubView(r.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                      reportSubView === r.id ? 'bg-white text-slate-900' : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>

              <select
                value={selectedSafeFilter}
                onChange={(e) => setSelectedSafeFilter(e.target.value)}
                className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-semibold text-slate-800"
              >
                {!isStationMgr && <option value="ALL">Toàn bộ các két 1111</option>}
                {authorizedSafes.map((sf) => (
                  <option key={sf.code} value={sf.code}>
                    {sf.label}
                  </option>
                ))}
              </select>
            </div>

            {reportSubView === 'DAILY_BALANCES' ? (
              <div className="bg-white rounded-[var(--radius-lg)]-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 overflow-hidden">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="text-slate-400 font-medium border-b border-slate-100">
                      <th className="p-3.5">Tài khoản két</th>
                      <th className="p-3.5 text-right">Dư đầu kỳ</th>
                      <th className="p-3.5 text-right">Tổng Thu (Nợ 1111)</th>
                      <th className="p-3.5 text-right">Tổng Chi (Có 1111)</th>
                      <th className="p-3.5 text-right">Tồn quỹ hiện tại</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {safeBalancesSummary.map((sf) => (
                      <tr key={sf.code} className="hover:bg-slate-50/70">
                        <td className="p-3.5 font-bold text-slate-900">{sf.label}</td>
                        <td className="p-3.5 text-right font-mono tabular-nums">{formatVND(sf.opening)} ₫</td>
                        <td className="p-3.5 text-right font-mono tabular-nums text-emerald-700">+{formatVND(sf.inAmount)} ₫</td>
                        <td className="p-3.5 text-right font-mono tabular-nums text-rose-700">-{formatVND(sf.outAmount)} ₫</td>
                        <td className="p-3.5 text-right font-mono tabular-nums font-bold text-slate-900">{formatVND(sf.closing)} ₫</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="bg-white rounded-[var(--radius-lg)]-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-slate-900">
                    {reportSubView === 'S07_DN'
                      ? 'Sổ Quỹ Tiền Mặt (Mẫu S07-DN)'
                      : reportSubView === 'S03A1_DN'
                      ? 'Sổ Nhật Ký Thu Tiền (Mẫu S03a1-DN)'
                      : 'Sổ Nhật Ký Chi Tiền (Mẫu S03a2-DN)'}
                  </span>
                  <div className="font-mono text-slate-600 tabular-nums">
                    Đầu kỳ: <b>{formatVND(cashReportData.openBal)} ₫</b> • Cuối kỳ:{' '}
                    <b className="text-[#0D9488]">{formatVND(cashReportData.closingBal)} ₫</b>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="text-slate-400 font-medium border-b border-slate-100">
                        <th className="p-3.5">Ngày</th>
                        <th className="p-3.5">Số CT</th>
                        <th className="p-3.5">Diễn giải</th>
                        <th className="p-3.5">TK Đối ứng</th>
                        <th className="p-3.5 text-right">Thu (VNĐ)</th>
                        <th className="p-3.5 text-right">Chi (VNĐ)</th>
                        {reportSubView === 'S07_DN' && <th className="p-3.5 text-right">Tồn quỹ (VNĐ)</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(reportSubView === 'S07_DN'
                        ? cashReportData.s07Rows
                        : reportSubView === 'S03A1_DN'
                        ? cashReportData.s03a1Rows
                        : cashReportData.s03a2Rows
                      ).map((row) => (
                        <tr key={`${row.voucher_no}_${row.id}`} className="hover:bg-slate-50/70">
                          <td className="p-3.5 font-mono text-slate-600 whitespace-nowrap">{row.voucher_date}</td>
                          <td className="p-3.5 font-mono font-bold text-slate-900 whitespace-nowrap">{row.voucher_no}</td>
                          <td className="p-3.5 text-slate-700 max-w-[300px] truncate">{row.reason}</td>
                          <td className="p-3.5 font-mono text-slate-600">{row.contra}</td>
                          <td className="p-3.5 text-right font-mono tabular-nums text-emerald-700 font-semibold">
                            {row.inAmount > 0 ? formatVND(row.inAmount) : '-'}
                          </td>
                          <td className="p-3.5 text-right font-mono tabular-nums text-rose-700 font-semibold">
                            {row.outAmount > 0 ? formatVND(row.outAmount) : '-'}
                          </td>
                          {reportSubView === 'S07_DN' && (
                            <td className="p-3.5 text-right font-mono tabular-nums font-bold text-slate-900">
                              {formatVND(row.runningBalance)}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </ErpProcessHub>

      {/* MODAL LẬP PHIẾU THU (PT) / PHIẾU CHI (PC) TINH GỌN */}
      {voucherModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-xl w-full border border-slate-100 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-[#F4FAF9]/60">
              <div className="flex items-center gap-2.5">
                <span
                  className={`w-9 h-9 rounded-[var(--radius-md)] flex items-center justify-center ${
                    voucherModal.voucher_type === 'PT'
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-rose-100 text-rose-700'
                  }`}
                >
                  <i className={`ph ${voucherModal.voucher_type === 'PT' ? 'ph-arrow-down-left' : 'ph-arrow-up-right'} text-lg`} />
                </span>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    {voucherModal.voucher_type === 'PT' ? 'Lập Phiếu Thu Tiền Mặt (01-TT)' : 'Lập Phiếu Chi Tiền Mặt (02-TT)'}
                  </h3>
                  <p className="text-[11px] text-slate-500">Chuẩn định khoản kép TT99/2025/TT-BTC</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setVoucherModal(null)}
                className="text-slate-400 hover:text-slate-700 p-1"
              >
                <i className="ph ph-x text-lg" />
              </button>
            </div>

            <form onSubmit={handleSaveCashVoucher} className="p-6 space-y-4 text-xs">
              {voucherError && (
                <div className="p-3 rounded-[var(--radius-md)] bg-rose-50 border border-rose-200 text-rose-700 font-semibold flex items-center gap-2">
                  <i className="ph ph-warning-circle text-base shrink-0" />
                  <span>{voucherError}</span>
                </div>
              )}

              {showNonCashAlert && (
                <div className="p-3 rounded-[var(--radius-md)] bg-rose-50 border border-rose-300 text-rose-800 font-semibold flex items-start gap-2">
                  <i className="ph ph-warning-octagon text-base text-rose-600 shrink-0 mt-0.5" />
                  <span>
                    Cảnh báo thuế GTGT/TNDN: Khoản chi tiền mặt từ {formatVND(nonCashThreshold)} ₫ trở lên sẽ không đủ điều kiện thanh toán không dùng tiền mặt để khấu trừ VAT!
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Loại nghiệp vụ (Tự gợi ý TK)</label>
                  <select
                    value={voucherModal.presetId}
                    onChange={(e) => {
                      const presets = voucherModal.voucher_type === 'PT' ? CASH_RECEIPT_PRESETS : CASH_PAYMENT_PRESETS;
                      const found = presets.find((p) => p.id === e.target.value);
                      setVoucherModal((prev) => ({
                        ...prev,
                        presetId: e.target.value,
                        contra_account: found?.contra || prev.contra_account,
                        reason: prev.request_id ? prev.reason : found?.desc || prev.reason,
                      }));
                    }}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-semibold text-slate-800"
                  >
                    {(voucherModal.voucher_type === 'PT' ? CASH_RECEIPT_PRESETS : CASH_PAYMENT_PRESETS).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Ngày hạch toán *</label>
                  <input
                    type="date"
                    required
                    value={voucherModal.voucher_date}
                    onChange={(e) => setVoucherModal((prev) => ({ ...prev, voucher_date: e.target.value }))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">
                    {voucherModal.voucher_type === 'PT' ? 'Két nhận tiền (TK Nợ) *' : 'Két chi tiền (TK Có) *'}
                  </label>
                  <select
                    value={voucherModal.safe_account}
                    onChange={(e) => setVoucherModal((prev) => ({ ...prev, safe_account: e.target.value }))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-bold text-teal-800"
                  >
                    {authorizedSafes.map((sf) => (
                      <option key={sf.code} value={sf.code}>
                        {sf.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-600 mb-1">
                    {voucherModal.voucher_type === 'PT' ? 'TK Đối ứng (TK Có) *' : 'TK Đối ứng (TK Nợ) *'}
                  </label>
                  <SearchableSelect
                    value={voucherModal.contra_account}
                    searchPlaceholder="Gõ mã hoặc tên tài khoản..."
                    dropdownMinWidth={300}
                    options={TT99_CHART_OF_ACCOUNTS.map((acc) => ({
                      value: acc.code,
                      label: `${acc.code} — ${acc.name}`,
                    }))}
                    onChange={(val) => setVoucherModal((prev) => ({ ...prev, contra_account: val }))}
                    className="font-mono font-bold py-2 bg-slate-50"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">
                    Đối tượng (KH / NCC / Nhân sự) {isPartnerRequiredForModal && <span className="text-rose-600">*</span>}
                  </label>
                  <input
                    type="text"
                    list="cash-partner-datalist"
                    required={Boolean(isPartnerRequiredForModal)}
                    value={voucherModal.partner_name}
                    onChange={(e) => {
                      const val = e.target.value;
                      const match = combinedPartners.find((p) => p.name === val);
                      setVoucherModal((prev) => ({
                        ...prev,
                        partner_name: val,
                        partner_tax_code: match?.taxCode || prev.partner_tax_code,
                      }));
                    }}
                    placeholder="Chọn hoặc nhập tên đối tượng..."
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-medium"
                  />
                  <datalist id="cash-partner-datalist">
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
                    value={voucherModal.amount}
                    onChange={(val) => setVoucherModal((prev) => ({ ...prev, amount: val }))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-sm text-slate-900 focus:bg-white focus:border-teal-500"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-600 mb-1">Lý do / Diễn giải *</label>
                <input
                  type="text"
                  required
                  value={voucherModal.reason}
                  onChange={(e) => setVoucherModal((prev) => ({ ...prev, reason: e.target.value }))}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] font-medium"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setVoucherModal(null)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-[var(--radius-md)] font-semibold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={isSavingVoucher}
                  className="px-5 py-2 bg-[#0F294A] hover:bg-[#12355B] text-white rounded-[var(--radius-md)] font-bold flex items-center gap-1.5"
                >
                  <i className="ph ph-check-circle" />
                  <span>{isSavingVoucher ? 'Đang ghi sổ...' : 'Xác nhận & Ghi sổ'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL IN A4 CHỨNG TỪ (PT 01-TT, PC 02-TT, KKQ 08a-TT) */}
      <VoucherPreviewModal
        isOpen={Boolean(previewVoucherData)}
        onClose={() => setPreviewVoucherData(null)}
        voucherData={previewVoucherData}
      />

      {/* MODAL XEM / BỎ GHI / SỬA CHỨNG TỪ CHUẨN MISA */}
      {editVoucherTarget && (
        <VoucherDetailEditModal
          voucherId={editVoucherTarget.id}
          voucherNo={editVoucherTarget.no}
          onClose={() => setEditVoucherTarget(null)}
        />
      )}
    </>
  );
}
