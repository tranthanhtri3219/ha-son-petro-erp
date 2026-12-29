import React, { useState, useMemo, useEffect, useRef } from 'react';
import * as XLSX from 'xlsx';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import DocStatusBadge from '../components/DocStatusBadge';
import DocumentUnlockModal from '../components/DocumentUnlockModal';
import PrivateAttachmentPreview from '../components/PrivateAttachmentPreview';
import MobileShiftWizard from '../components/mobile/MobileShiftWizard';
import ShiftDailyExecutivePrintModal from '../components/ShiftDailyExecutivePrintModal';
import CurrencyInput from '../components/CurrencyInput';
import SearchableSelect from '../components/SearchableSelect';
import QuickFuelPickupModal from '../components/QuickFuelPickupModal';
import {
  fetchShiftB2bPickupsRemote,
  linkPickupsToShiftRemote,
} from '../services/b2bCreditService';
import { computeFuelVolumeMetrics, calculateDispenserLiters, calculateNetSoldLiters, calculateTankDeductLiters } from '../utils/fuelVolumeFormula';
import { downloadEgasTemplate } from '../utils/excelTemplateGenerator';
import { getTodayVN } from '../utils/vnDate';
import { getAllowedStations } from '../utils/appSafetyGuards';
import { isSupabaseMode } from '../utils/dataMode';
import {
  sameStationId,
  buildShiftNozzlesForStation,
} from '../services/stationInfrastructureService';
import { computeNozzleReading } from '../utils/erpHelpers';
import { resolveRetailFuelVatPolicy, splitGrossAmountForVat } from '../utils/tt99ComplianceEngine';
import {
  getStationShiftSchedule,
  isThursdayDate,
  addDaysVN,
  computeShiftPriceTimestamp,
  computeNextSequentialShift,
  findPreviousShiftForStation,
  buildShiftTimeLabel,
} from '../utils/shiftScheduleHelper';
import {
  Badge,
  Button,
  DataTableShell,
  EmptyState,
} from '../components/ui/IndustrialUI';

const SHIFT_LABELS = {
  CA_SANG: 'Ca Sáng (06:00 - 14:00)',
  CA_CHIEU: 'Ca Chiều (14:00 - 22:00)',
  CA_NGAY: 'Chốt Ca Ngày hằng ngày',
  CUTOVER_PRE_15H: 'Ca Cắt Trước 15:00 T5 (Giá cũ)',
  CUTOVER_POST_15H: 'Ca Sau 15:00 T5 (Giá mới)',
  CHOT_DOI_GIA_15H: 'Chốt Cắt Ca Đổi Giá (15:00)',
};

const DEFAULT_NOZZLE_TEMPLATE = (retailPrices) => [
  { pump_no: 1, nozzle_no: 1, fuel_type: 'E10_RON95_III', fuel_label: 'Xăng E10 RON 95-III (Vòi 1)', is_internal: false, mech_open: 0, mech_close: 0, elec_open: 0, elec_close: 0, venting_liters: 0, calibration_return_liters: 0, calibration_note: '', unit_price: retailPrices?.E10_RON95_III || retailPrices?.RON95_III || 0 },
  { pump_no: 2, nozzle_no: 4, fuel_type: 'DO_005S', fuel_label: 'Dầu DO 0,05S-II (Vòi 4)', is_internal: false, mech_open: 0, mech_close: 0, elec_open: 0, elec_close: 0, venting_liters: 0, calibration_return_liters: 0, calibration_note: '', unit_price: retailPrices?.DO_005S || 0 },
  { pump_no: 3, nozzle_no: 6, fuel_type: 'E10_RON95_III', fuel_label: 'Xăng E10 RON 95-III (Vòi 6)', is_internal: false, mech_open: 0, mech_close: 0, elec_open: 0, elec_close: 0, venting_liters: 0, calibration_return_liters: 0, calibration_note: '', unit_price: retailPrices?.E10_RON95_III || retailPrices?.RON95_III || 0 },
  { pump_no: 5, nozzle_no: 10, fuel_type: 'RON95_V', fuel_label: 'Xăng E10 RON 95-V (Vòi 10)', is_internal: false, mech_open: 0, mech_close: 0, elec_open: 0, elec_close: 0, venting_liters: 0, calibration_return_liters: 0, calibration_note: '', unit_price: retailPrices?.RON95_V || retailPrices?.E10_RON95_III || retailPrices?.RON95_III || 0 },
  { pump_no: 6, nozzle_no: 12, fuel_type: 'DO_005S', fuel_label: 'Dầu DO 0,05S (Vòi 12 - Cấp phát nội bộ)', is_internal: true, mech_open: 0, mech_close: 0, elec_open: 0, elec_close: 0, venting_liters: 0, calibration_return_liters: 0, calibration_note: '', unit_price: 0 },
  { pump_no: 7, nozzle_no: 13, fuel_type: 'DO_0001S', fuel_label: 'Dầu DO 0,001S-V (Vòi 13)', is_internal: false, mech_open: 0, mech_close: 0, elec_open: 0, elec_close: 0, venting_liters: 0, calibration_return_liters: 0, calibration_note: '', unit_price: retailPrices?.DO_0001S || 0 },
];

export default function ShiftLogs({ searchQuery = '', setActiveTab }) {
  const { userProfile } = useAuth();
  const {
    shiftLogs,
    stations = [],
    tankBaremTables = [],
    pumpNozzles = [],
    systemConfig,
    isPeriodLocked,
    creditCustomers,
    creditTransactions = [],
    openingBalances,
    partners = [],
    companyId,
    currentRetailPrices,
    getStationRetailPrice,
    getRetailPriceAt,
    createShiftLog,
    editShiftLog,
    deleteShiftLog,
    confirmShiftBankDeposit,
    submitCashDeposit,
    confirmCashDeposit,
    cashDeposits = [],
    purchaseInvoices = [],
    tankDeliveries = [],
    itemsCatalog = [],
    loadMoreShifts,
    unlockDocument,
    lockDocument,
    compressFieldImage,
    dailyReconciliations,
    saveDailyReconciliation,
    postDailyReconciliation,
    unlockDailyReconciliation,
    salesInvoices = [],
    getFuelSalesInvoicesForReconcile,
    manualJournalEntries,
  } = useData();

  const [activeMainTab, setActiveMainTab] = useState('m16'); // 'm16' | 'reconciliation'
  const [subTab, setSubTab] = useState('NOZZLE_SHIFTS'); // NOZZLE_SHIFTS or CASH_LEDGER_M16
  const [stationFilter, setStationFilter] = useState('ALL');
  const [shiftFilter, setShiftFilter] = useState('ALL');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingShiftId, setEditingShiftId] = useState(null);
  const [deletingShiftId, setDeletingShiftId] = useState(null);
  const [selectedShiftDetail, setSelectedShiftDetail] = useState(null);
  const [executivePrintShift, setExecutivePrintShift] = useState(null);
  const [reportFile, setReportFile] = useState(null);
  const [unlockingDoc, setUnlockingDoc] = useState(null);

  // States cho Tab Đối Chiếu EGAS & HĐĐT theo Ngày
  const [reconDate, setReconDate] = useState(() => getTodayVN());
  const [reconStationId, setReconStationId] = useState(() => userProfile.station_id || stations[0]?.id || '');
  const [reconStatusFilter, setReconStatusFilter] = useState('ALL');
  const [localEgasInvoices, setLocalEgasInvoices] = useState(null);
  const [reconNotes, setReconNotes] = useState('');
  const [reconActionMsg, setReconActionMsg] = useState('');

  // Modal duyệt tiền nộp về công ty (1111-CHxx -> 1121 / 1111-VP) & trạng thái tải thêm lịch sử
  const [previewImg, setPreviewImg] = useState(null);
  const [confirmingShift, setConfirmingShift] = useState(null);
  const [confirmingDeposit, setConfirmingDeposit] = useState(null);
  const [depositDestination, setDepositDestination] = useState('BANK'); // 'BANK' | 'OFFICE_CASH'
  const [confirmedDepositAmount, setConfirmedDepositAmount] = useState('');
  const [targetBank, setTargetBank] = useState('1121');
  const [confirmSuccessBanner, setConfirmSuccessBanner] = useState('');
  const [errorBanner, setErrorBanner] = useState('');
  const [loadingMoreShifts, setLoadingMoreShifts] = useState(false);

  // Giữ đối tượng File nén tạm trong RAM + URL preview tạm (tự revokeObjectURL, TUYỆT ĐỐI không lưu vào DB)
  const [pendingDepositReceiptFile, setPendingDepositReceiptFile] = useState(null);
  const [pendingMechMeterFile, setPendingMechMeterFile] = useState(null);
  const [depositPreviewUrl, setDepositPreviewUrl] = useState('');
  const [mechPreviewUrl, setMechPreviewUrl] = useState('');

  useEffect(() => {
    return () => {
      if (depositPreviewUrl) URL.revokeObjectURL(depositPreviewUrl);
    };
  }, [depositPreviewUrl]);

  useEffect(() => {
    return () => {
      if (mechPreviewUrl) URL.revokeObjectURL(mechPreviewUrl);
    };
  }, [mechPreviewUrl]);

  const clearPendingShiftPhotos = () => {
    setPendingDepositReceiptFile(null);
    setPendingMechMeterFile(null);
    setDepositPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return '';
    });
    setMechPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return '';
    });
  };

  // State cho Form lập Bảng giao ca chi tiết từng Vòi bơm + Bán nhớt + Quỹ tiền mặt
  const [form, setForm] = useState({
    station_id: userProfile.station_id || stations[0]?.id || '',
    seller_name: userProfile?.full_name || 'Ca Trưởng & Tổ Bơm',
    shift_date: getTodayVN(),
    shift_type: 'CA_NGAY',
    is_price_change_shift: false,
    opening_cash_balance: 0,
    cash_collected: '',
    qr_transfer_collected: '',
    customer_bank_transfer: '',
    pos_card_collected: '',
    b2b_credit_sales: '',
    discrepancy_reason: '',
    pump_calibration_amount: 0,
    shift_expense_amount: 0,
    debt_collected_amount: 0,
    bank_deposited: 0,
    deposit_receipt_img: '',
    mech_meter_img: '',
    note: '',
  });
  const [chainSuccessBanner, setChainSuccessBanner] = useState('');
  const [isSavingShift, setIsSavingShift] = useState(false);
  const continueNextAfterSaveRef = useRef(false);
  const [showQuickPickupModal, setShowQuickPickupModal] = useState(false);
  const [quickPickupAppendToM16, setQuickPickupAppendToM16] = useState(false);
  const [pullingB2bPickups, setPullingB2bPickups] = useState(false);
  const [pulledB2bNotice, setPulledB2bNotice] = useState('');
  const [pulledPickupIds, setPulledPickupIds] = useState([]);

  const activeStationObj = useMemo(
    () => (stations || []).find((s) => sameStationId(s.id, userProfile.station_id || form.station_id)) || stations?.[0] || null,
    [stations, userProfile.station_id, form.station_id]
  );

  const activeStationSchedule = useMemo(
    () => getStationShiftSchedule(activeStationObj, systemConfig),
    [activeStationObj, systemConfig]
  );

  const isFormThursday = useMemo(() => isThursdayDate(form.shift_date), [form.shift_date]);

  const resolveUnitPriceForDateShift = (fuelType, stationId, shiftDate, shiftType, cutoffTime) => {
    const ts = computeShiftPriceTimestamp(shiftDate, shiftType, cutoffTime);
    if (typeof getRetailPriceAt === 'function') {
      const p = Number(getRetailPriceAt(fuelType, stationId, ts) || 0);
      if (p > 0) return p;
    }
    if (typeof getStationRetailPrice === 'function') {
      const p = Number(getStationRetailPrice(fuelType, stationId) || 0);
      if (p > 0) return p;
    }
    return Number(currentRetailPrices?.[fuelType] || 0);
  };

  const [nozzleRows, setNozzleRows] = useState(() =>
    buildShiftNozzlesForStation({
      stationId: userProfile.station_id || stations[0]?.id || '',
      pumpNozzles,
      tanks: tankBaremTables,
      shiftLogs,
      getRetailPriceAt,
      currentRetailPrices,
      isSupabase: isSupabaseMode(),
      localFallbackTemplate: DEFAULT_NOZZLE_TEMPLATE,
    })
  );

  const [lubeRows, setLubeRows] = useState([
    { id: 1, lube_name: 'Dầu nhớt Castrol Power 1 (Lon 1L)', quantity: 0, unit_price: 102540 },
    { id: 2, lube_name: 'Nhớt N68 (Lít)', quantity: 0, unit_price: 56000 },
  ]);

  const [creditRows, setCreditRows] = useState([
    {
      customer_id: '',
      vehicle_plate: '',
      fuel_type: 'RON95_III',
      volume_liters: 0,
      amount: 0,
    },
  ]);

  // Hợp nhất khách hàng B2B từ creditCustomers và công nợ đối tác nhập đầu kỳ (kèm short_name & ưu tiên trạm đang chọn)
  const availableCreditCustomers = useMemo(() => {
    const partnerById = new Map((Array.isArray(partners) ? partners : []).map((p) => [String(p.id), p]));
    const partnerByTax = new Map(
      (Array.isArray(partners) ? partners : [])
        .filter((p) => p?.tax_code || p?.partner_code)
        .map((p) => [String(p.tax_code || p.partner_code).trim(), p])
    );
    const activeStId = userProfile.station_id || form.station_id;
    const base = (Array.isArray(creditCustomers) ? creditCustomers : []).map((c) => {
      const pObj =
        (c.partner_id && partnerById.get(String(c.partner_id))) ||
        partnerByTax.get(String(c.tax_code || c.customer_code || '').trim()) ||
        null;
      return {
        ...c,
        partner_id: c.partner_id || pObj?.id || null,
        short_name: c.short_name || pObj?.short_name || '',
        station_id: c.station_id || pObj?.station_id || null,
      };
    });
    const obPartners = Array.isArray(openingBalances?.partners) ? openingBalances.partners : [];
    const extraPartners = Array.isArray(partners) ? partners : [];
    [...obPartners, ...extraPartners].forEach((p, idx) => {
      const pName = p?.partner_name || p?.name || '';
      const pType = String(p?.partner_type || p?.role || '').toUpperCase();
      if (!pName || pType === 'SUPPLIER' || String(p?.partner_code || '').toUpperCase() === 'KHACH_LE') return;
      const exists = base.some(
        (c) =>
          (c.company_name || '').toLowerCase() === pName.toLowerCase() ||
          (p.tax_code && c.tax_code && String(c.tax_code).trim() === String(p.tax_code).trim())
      );
      if (!exists) {
        base.push({
          id: p.partner_id || p.id || `ob-cust-${idx}`,
          partner_id: p.id || null,
          company_name: pName,
          short_name: p.short_name || '',
          tax_code: p.tax_code || '',
          station_id: p.station_id || null,
        });
      }
    });
    return base.sort((a, b) => {
      const aSame = Boolean(activeStId && sameStationId(a.station_id, activeStId));
      const bSame = Boolean(activeStId && sameStationId(b.station_id, activeStId));
      if (aSame !== bSame) return aSame ? -1 : 1;
      return String(a.short_name || a.company_name || '').localeCompare(String(b.short_name || b.company_name || ''), 'vi');
    });
  }, [creditCustomers, openingBalances, partners, userProfile.station_id, form.station_id]);

  const creditCustomerSelectOptions = useMemo(() => {
    const activeStId = userProfile.station_id || form.station_id;
    return availableCreditCustomers.map((c) => {
      const sameSt = Boolean(activeStId && sameStationId(c.station_id, activeStId));
      return {
        value: String(c.id),
        label: c.short_name ? `${c.short_name} — ${c.company_name}` : c.company_name,
        sublabel: `${c.tax_code || ''}${sameSt ? ' • Trạm này' : ''}`,
        keywords: `${c.short_name || ''} ${c.company_name || ''} ${c.tax_code || ''}`,
      };
    });
  }, [availableCreditCustomers, userProfile.station_id, form.station_id]);

  const handlePullB2bPickupsForShift = async () => {
    const targetStId = userProfile.station_id || form.station_id || stations[0]?.id || '';
    const targetDate = form.shift_date || getTodayVN();
    const prevDate = addDaysVN(targetDate, -1);
    if (!targetStId) return;

    setPullingB2bPickups(true);
    setPulledB2bNotice('');
    try {
      let rows = [];
      if (isSupabaseMode()) {
        const res = await fetchShiftB2bPickupsRemote({
          companyId: companyId || userProfile?.company_id,
          stationId: targetStId,
          dateFrom: prevDate,
          dateTo: targetDate,
          includeShiftLogId: editingShiftId || null,
        });
        if (res?.error) {
          setPulledB2bNotice(`error:${res.error}`);
          return;
        }
        rows = Array.isArray(res?.data) ? res.data : [];
      } else {
        rows = (Array.isArray(creditTransactions) ? creditTransactions : []).filter((tx) => {
          if (!tx) return false;
          const tType = String(tx.tx_type || '').toUpperCase();
          if (tType !== 'FUEL_PICKUP' && tType !== 'CREDIT_SALE') return false;
          if (!sameStationId(tx.station_id, targetStId)) return false;
          const d = String(tx.tx_date || '').slice(0, 10);
          if (d < prevDate || d > targetDate) return false;
          return !tx.shift_log_id || (editingShiftId && String(tx.shift_log_id) === String(editingShiftId));
        });
      }

      if (rows.length === 0) {
        setPulledB2bNotice(
          `Chưa có phiếu lấy hàng B2B nào chưa chốt ca của trạm trong khung ${prevDate} → ${targetDate}. Bạn có thể bấm "+ Ghi phiếu lấy hàng" ngay bên cạnh.`
        );
        return;
      }

      const mappedRows = rows.map((r) => {
        const matchedCust = availableCreditCustomers.find(
          (c) =>
            String(c.id) === String(r.b2b_customer_id || r.customer_id) ||
            (r.partner_id && String(c.partner_id || c.id) === String(r.partner_id))
        );
        const plateText = [r.vehicle_plate, r.driver_name].filter(Boolean).join(' • ');
        return {
          pickup_id: r.id || null,
          customer_id: matchedCust ? String(matchedCust.id) : String(r.customer_id || r.b2b_customer_id || r.partner_id || ''),
          vehicle_plate: plateText || r.note || '',
          fuel_type: r.fuel_type || 'DO_005S',
          volume_liters: Number(r.volume_liters ?? r.liters ?? 0),
          amount: Math.round(Number(r.amount || 0)),
        };
      });

      const totalAmt = mappedRows.reduce((s, r) => s + Number(r.amount || 0), 0);
      setCreditRows(mappedRows);
      setPulledPickupIds(rows.map((r) => r.id).filter(Boolean));
      setForm((prev) => ({ ...prev, b2b_credit_sales: totalAmt }));
      setPulledB2bNotice(
        `✓ Đã kéo tự động ${mappedRows.length} phiếu lấy hàng B2B (Tổng ${formatVND(totalAmt)} ₫) trong khung ${prevDate} → ${targetDate}!`
      );
    } finally {
      setPullingB2bPickups(false);
    }
  };

  // Chế độ Nhập nhanh Hiện trường cho Cửa hàng trưởng (NOTE 6)
  const [isMobileQuickMode, setIsMobileQuickMode] = useState(
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const [mobileSavedBanner, setMobileSavedBanner] = useState('');
  const [mobileStationId, setMobileStationId] = useState(() => {
    const firstAllowed = getAllowedStations(userProfile, stations)[0];
    return firstAllowed?.id ?? '';
  });
  const [mobileShiftType, setMobileShiftType] = useState('CA_NGAY');
  const [mobileShiftDate, setMobileShiftDate] = useState(() => getTodayVN());
  const [mobileNozzleInputs, setMobileNozzleInputs] = useState({});
  const [mobileChannels, setMobileChannels] = useState({
    cash_collected: 0,
    qr_collected: 0,
    b2b_collected: 0,
    card_collected: 0,
    bank_deposited: 0,
  });

  const formatVND = (num) => new Intl.NumberFormat('vi-VN').format(Math.round(Number(num || 0)));
  const formatDecimal = (num, digits = 3) =>
    Number(num || 0).toLocaleString('vi-VN', {
      minimumFractionDigits: 0,
      maximumFractionDigits: digits,
    });

  const mobileNozzleList = useMemo(() => {
    const base = buildShiftNozzlesForStation({
      stationId: mobileStationId,
      pumpNozzles,
      tanks: tankBaremTables,
      shiftLogs,
      shiftTimestamp: new Date(`${mobileShiftDate}T12:00:00+07:00`).getTime(),
      getRetailPriceAt,
      currentRetailPrices,
      isSupabase: isSupabaseMode(),
      localFallbackTemplate: DEFAULT_NOZZLE_TEMPLATE,
    });
    return base.map((nz) => {
      const key = nz.nozzle_id || nz.nozzle_no;
      const custom = mobileNozzleInputs[key] || mobileNozzleInputs[nz.nozzle_no] || {};
      const elec_open = custom.elec_open !== undefined ? Number(custom.elec_open) : Number(nz.elec_open);
      const elec_close = custom.elec_close !== undefined ? Number(custom.elec_close) : Number(nz.elec_close);
      const unit_price = nz.is_internal
        ? 0
        : Number(
            nz.unit_price ||
              (getStationRetailPrice ? getStationRetailPrice(nz.fuel_type, mobileStationId) : currentRetailPrices[nz.fuel_type] || 0)
          );
      const calReturn = Number(custom.calibration_return_liters || 0);
      const computed = computeNozzleReading(
        {
          ...nz,
          elec_open,
          elec_close,
          calibration_return_liters: calReturn,
          unit_price,
        },
        currentRetailPrices
      );
      return {
        ...nz,
        elec_open,
        elec_close,
        unit_price: computed.unit_price,
        calibration_return_liters: calReturn,
        calibration_note: custom.calibration_note || '',
        sold_liters: computed.sold_liters,
        amount: computed.amount,
        meter_img: custom.meter_img || '',
      };
    });
  }, [
    mobileStationId,
    mobileShiftDate,
    pumpNozzles,
    tankBaremTables,
    shiftLogs,
    getRetailPriceAt,
    currentRetailPrices,
    mobileNozzleInputs,
    getStationRetailPrice,
  ]);

  const mobileTotalFuelRevenue = useMemo(() => {
    return mobileNozzleList.reduce((sum, nz) => sum + nz.amount, 0);
  }, [mobileNozzleList]);

  const mobileTotalSoldLiters = useMemo(() => {
    return mobileNozzleList.reduce((sum, nz) => sum + nz.sold_liters, 0);
  }, [mobileNozzleList]);

  const mobileTotalCollected = useMemo(() => {
    return (
      Number(mobileChannels.cash_collected || 0) +
      Number(mobileChannels.qr_collected || 0) +
      Number(mobileChannels.b2b_collected || 0) +
      Number(mobileChannels.card_collected || 0)
    );
  }, [mobileChannels]);

  const mobileDiscrepancy = useMemo(() => {
    return mobileTotalCollected - mobileTotalFuelRevenue;
  }, [mobileTotalCollected, mobileTotalFuelRevenue]);

  const handleMobileShiftSubmit = async (isDepositNow = false) => {
    try {
      const depositAmt = isDepositNow ? Number(mobileChannels.bank_deposited || 0) : Number(mobileChannels.bank_deposited || 0);
      const targetSt = stations?.find((s) => sameStationId(s.id, mobileStationId)) || {
        id: mobileStationId,
        station_code: userProfile?.station_code || '',
        name: userProfile?.station_name || 'Cửa hàng xăng dầu',
      };

      const payload = {
        station_id: mobileStationId,
        station_code: targetSt.station_code || targetSt.code || '',
        seller_name: userProfile?.full_name || 'Cửa hàng trưởng',
        shift_date: mobileShiftDate,
        shift_type: mobileShiftType,
        shift_time_label: SHIFT_LABELS[mobileShiftType] || mobileShiftType,
        is_price_change_shift: mobileShiftType === 'CHOT_DOI_GIA_15H',
        opening_cash_balance:
          typeof getStationSafeCash === 'function'
            ? Number(getStationSafeCash(targetSt.station_code || targetSt.code || '') || 0)
            : 0,
        customer_bank_transfer: Number(mobileChannels.qr_collected || 0),
        pos_card_collected: Number(mobileChannels.card_collected || 0),
        credit_sales_amount: Number(mobileChannels.b2b_collected || 0),
        bank_deposited: depositAmt,
        nozzle_readings: mobileNozzleList.map((nz) => ({
          nozzle_id: nz.nozzle_id || nz.id || null,
          tank_id: nz.tank_id || null,
          pump_code: nz.pump_code || `P${nz.pump_no}`,
          nozzle_code: nz.nozzle_code || `V${nz.nozzle_no}`,
          pump_no: nz.pump_no,
          nozzle_no: nz.nozzle_no,
          fuel_type: nz.fuel_type,
          fuel_label: nz.fuel_label,
          is_internal: Boolean(nz.is_internal),
          meter_max_value: Number(nz.meter_max_value ?? 999999.999),
          mech_open: nz.mech_open,
          mech_close: nz.mech_close,
          elec_open: nz.elec_open,
          elec_close: nz.elec_close,
          venting_liters: 0,
          calibration_return_liters: Number(nz.calibration_return_liters || 0),
          calibration_note: nz.calibration_note || '',
          unit_price: nz.unit_price,
          meter_img: nz.meter_img || null,
        })),
        lube_sales: lubeRows || [],
        shift_credit_items: [],
        note: `Chốt nhanh qua Mobile Field Mode lúc ${new Date().toLocaleTimeString('vi-VN')}`,
      };

      const newShift = await createShiftLog(payload);
      if (newShift?.blocked || newShift?.error) {
        setErrorBanner(String(newShift.message || 'Chặn xuất kho vượt tồn bồn.').replace(/!+$/g, '.'));
        return;
      }
      setErrorBanner('');
      setMobileSavedBanner(
        `Đã chốt ca và gửi về Văn phòng thành công. Trạm: ${newShift.station_code || targetSt.station_code || ''} - Ca: ${SHIFT_LABELS[mobileShiftType] || mobileShiftType} (DT: ${formatVND(newShift.egas_revenue)} ₫, Nộp NH: ${formatVND(newShift.bank_deposited)} ₫)`
      );
      setTimeout(() => setMobileSavedBanner(''), 7000);
    } catch (err) {
      setErrorBanner(String(err.message || 'Lỗi khi chốt ca mobile.').replace(/!+$/g, '.'));
    }
  };

  // Lọc danh sách ca trực (Khóa bảo mật RBAC theo trạm phụ trách)
  const filteredShifts = useMemo(() => {
    let targetFilter = stationFilter;
    if (userProfile?.role_code === 'STATION_MGR') {
      targetFilter =
        userProfile.assigned_station_id ||
        userProfile.station_code ||
        userProfile.station_id ||
        'HSP-CH01';
    }
    return shiftLogs.filter((s) => {
      if (targetFilter !== 'ALL') {
        const matchId =
          String(s.station_id) === String(targetFilter) ||
          (targetFilter === 'HSP-CH01' && (s.station_id === 1 || String(s.station_id) === '1')) ||
          (targetFilter === 'HSP-CH02' && (s.station_id === 2 || String(s.station_id) === '2')) ||
          (targetFilter === 'HSP-CH03' && (s.station_id === 3 || String(s.station_id) === '3')) ||
          (targetFilter === 'HSP-CH04' && (s.station_id === 4 || String(s.station_id) === '4')) ||
          (targetFilter === 1 && (s.station_code === 'HSP-CH01' || s.station_id === 1)) ||
          (targetFilter === 2 && (s.station_code === 'HSP-CH02' || s.station_id === 2)) ||
          (targetFilter === 3 && (s.station_code === 'HSP-CH03' || s.station_id === 3)) ||
          (targetFilter === 4 && (s.station_code === 'HSP-CH04' || s.station_id === 4));
        const matchCode = s.station_code === targetFilter;
        if (!matchId && !matchCode) return false;
      }
      if (shiftFilter !== 'ALL' && s.shift_type !== shiftFilter) return false;

      const q = searchQuery.trim().toLowerCase();
      if (q) {
        const matchStation =
          (s.station_name || '').toLowerCase().includes(q) ||
          (s.station_code || '').toLowerCase().includes(q);
        const matchMgr =
          (s.manager_name || '').toLowerCase().includes(q) ||
          (s.seller_name || '').toLowerCase().includes(q);
        const matchNote = (s.note || '').toLowerCase().includes(q);
        if (!matchStation && !matchMgr && !matchNote) return false;
      }
      return true;
    });
  }, [shiftLogs, stationFilter, shiftFilter, searchQuery, userProfile]);

  // 4 Chỉ số tổng hợp trên đầu trang
  const summary = useMemo(() => {
    return filteredShifts.reduce(
      (acc, item) => {
        acc.egas += Number(item.egas_revenue || 0);
        acc.cash += Number(item.cash_handed_over || 0);
        acc.bank += Number(item.bank_deposited || 0) + Number(item.customer_bank_transfer || 0);
        acc.credit += Number(item.credit_sales_amount || 0);
        return acc;
      },
      { egas: 0, cash: 0, bank: 0, credit: 0 }
    );
  }, [filteredShifts]);

  // Tính toán tự động bảng Vòi bơm + Bán nhớt + Công nợ + Quỹ tiền mặt trong Modal tạo ca
  const liveShiftCalc = useMemo(() => {
    const computedNozzles = nozzleRows.map((r) => {
      const mechLiters = Math.max(0, Number(r.mech_close || 0) - Number(r.mech_open || 0));
      const elecRaw = Math.max(0, Number(r.elec_close || 0) - Number(r.elec_open || 0));
      const venting = Number(r.venting_liters || 0);
      const calibrationReturn = Number(r.calibration_return_liters || 0);
      const soldLiters = Number(calculateNetSoldLiters(elecRaw, venting, calibrationReturn).toFixed(3));
      const diffMechElec = Number((soldLiters - mechLiters).toFixed(3));
      const price = r.is_internal ? 0 : Number(r.unit_price || 0);
      const amount = r.is_internal ? 0 : Math.round(soldLiters * price);

      return {
        ...r,
        mechLiters,
        venting_liters: venting,
        calibration_return_liters: calibrationReturn,
        calibration_note: r.calibration_note || '',
        sold_liters: soldLiters,
        diff_mech_elec: diffMechElec,
        amount,
      };
    });

    const totalCommercialLiters = computedNozzles
      .filter((n) => !n.is_internal)
      .reduce((s, n) => s + n.sold_liters, 0);
    const totalInternalLiters = computedNozzles
      .filter((n) => n.is_internal)
      .reduce((s, n) => s + n.sold_liters, 0);
    const fuelRevenue = computedNozzles.reduce((s, n) => s + n.amount, 0);

    const computedLubes = lubeRows.map((l) => ({
      ...l,
      amount: Math.round(Number(l.quantity || 0) * Number(l.unit_price || 0)),
    }));
    const lubeRevenue = computedLubes.reduce((s, l) => s + l.amount, 0);

    const totalGrossRevenue = fuelRevenue + lubeRevenue;
    const totalCreditInShift = creditRows.reduce((s, c) => s + Number(c.amount || 0), 0);

    // NOTE 3: PHƯƠNG TRÌNH DÒNG TIỀN M16 4 KÊNH
    // Kênh 1: cash_collected (Tiền mặt thu tại vòi)
    // Kênh 2: qr_transfer_collected (Chuyển khoản VietQR vào TK trạm)
    // Kênh 3: pos_card_collected (Quẹt thẻ máy POS)
    // Kênh 4: b2b_credit_sales (Doanh thu bán nợ B2B)
    const qrCollected = Number(form.qr_transfer_collected ?? form.customer_bank_transfer ?? 0);
    const posCollected = Number(form.pos_card_collected || 0);
    const b2bCredit =
      form.b2b_credit_sales !== undefined && form.b2b_credit_sales !== ''
        ? Number(form.b2b_credit_sales || 0)
        : totalCreditInShift;
    const defaultCash = Math.max(
      0,
      Math.round(totalGrossRevenue - b2bCredit - qrCollected - posCollected)
    );
    const cashCollected =
      form.cash_collected !== undefined && form.cash_collected !== ''
        ? Number(form.cash_collected || 0)
        : defaultCash;

    const total4Channels = cashCollected + qrCollected + posCollected + b2bCredit;
    const balanceDiff = total4Channels - totalGrossRevenue;
    const absDiff = Math.abs(balanceDiff);
    const shiftRoundingTolerance = Number(systemConfig?.accountingTax?.shift_rounding_tolerance ?? 5000);
    const isExactMatch = absDiff === 0;
    const isBalancedWithTolerance = absDiff <= shiftRoundingTolerance;
    const isMajorDiscrepancy = absDiff > shiftRoundingTolerance;

    // Tiền mặt thực thu trong ca = cashCollected - Chi trong ca / Lường trụ + Khách trả nợ tại trạm
    const netCashGeneratedInShift =
      cashCollected -
      Number(form.pump_calibration_amount || 0) -
      Number(form.shift_expense_amount || 0) +
      Number(form.debt_collected_amount || 0);

    // Tiền mặt còn giữ lại tại két trạm cuối ca = Tồn quỹ đầu ca + Tiền mặt thực thu trong ca - Đã nộp về Công ty
    const closingRetainedCash =
      Number(form.opening_cash_balance || 0) +
      netCashGeneratedInShift -
      Number(form.bank_deposited || 0);

    // Kiểm tra hạn mức tồn két sắt an toàn của trạm từ cấu hình hệ thống
    const matchedStationCfg = (systemConfig?.stations || []).find(
      (s) => sameStationId(s.id, form.station_id)
    );
    const safeLimit = Number(matchedStationCfg?.safe_cash_limit || 60000000);
    const isSafeLimitExceeded = closingRetainedCash > safeLimit;

    return {
      computedNozzles,
      computedLubes,
      totalCommercialLiters,
      totalInternalLiters,
      fuelRevenue,
      lubeRevenue,
      totalGrossRevenue,
      totalCreditInShift,
      cashCollected,
      qrCollected,
      posCollected,
      b2bCredit,
      total4Channels,
      balanceDiff,
      absDiff,
      shiftRoundingTolerance,
      isExactMatch,
      isBalancedWithTolerance,
      isMajorDiscrepancy,
      netCashGeneratedInShift,
      closingRetainedCash,
      safeLimit,
      isSafeLimitExceeded,
    };
  }, [nozzleRows, lubeRows, creditRows, form, systemConfig]);

  // Cảnh báo sai sót chỉ số Cơ / Điện tử theo thời gian thực (chống gõ ngược hoặc gõ thiếu số)
  const meterValidationIssues = useMemo(() => {
    const errors = [];
    const warnings = [];
    (liveShiftCalc.computedNozzles || []).forEach((nz) => {
      const label = nz.fuel_label || `Vòi ${nz.nozzle_no}`;
      const mOpen = Number(nz.mech_open || 0);
      const mClose = Number(nz.mech_close || 0);
      const eOpen = Number(nz.elec_open || 0);
      const eClose = Number(nz.elec_close || 0);
      if (mClose < mOpen) {
        errors.push(`${label}: Cơ cuối (${mClose}) nhỏ hơn Cơ đầu (${mOpen})`);
      }
      if (eClose < eOpen) {
        errors.push(`${label}: Điện tử cuối (${eClose}) nhỏ hơn Điện tử đầu (${eOpen})`);
      }
      if (mClose >= mOpen && eClose >= eOpen) {
        const diff = Math.abs((mClose - mOpen) - (eClose - eOpen));
        if (diff > 5) {
          warnings.push(`${label}: Lít Cơ (${(mClose - mOpen).toFixed(2)}L) lệch Điện tử (${(eClose - eOpen).toFixed(2)}L) tới ${diff.toFixed(2)}L`);
        }
      }
    });
    return { errors, warnings };
  }, [liveShiftCalc.computedNozzles]);

  const refreshNozzlePricesOnly = (stationId, shiftDate, shiftType, cutoffTime) => {
    setNozzleRows((prev) =>
      prev.map((nz) => {
        if (nz.is_internal) return nz;
        const nextPrice = resolveUnitPriceForDateShift(nz.fuel_type, stationId, shiftDate, shiftType, cutoffTime);
        return nextPrice > 0 ? { ...nz, unit_price: nextPrice, locked_unit_price: nextPrice } : nz;
      })
    );
  };

  const handleInheritFromPreviousShift = (overrideStationId = null, overrideDate = null, overrideType = null) => {
    const stId = overrideStationId || userProfile.station_id || form.station_id || stations[0]?.id || '';
    const sDate = overrideDate || form.shift_date || getTodayVN();
    const sType = overrideType || form.shift_type || 'CA_NGAY';
    const stObj = (stations || []).find((s) => sameStationId(s.id, stId)) || null;
    const sched = getStationShiftSchedule(stObj, systemConfig);
    const built = buildShiftNozzlesForStation({
      stationId: stId,
      pumpNozzles,
      tanks: tankBaremTables,
      shiftLogs,
      shiftDate: sDate,
      shiftType: sType,
      shiftTimestamp: computeShiftPriceTimestamp(sDate, sType, sched.daily_cutoff_time),
      getRetailPriceAt,
      currentRetailPrices,
      isSupabase: isSupabaseMode(),
      localFallbackTemplate: DEFAULT_NOZZLE_TEMPLATE,
    });
    setNozzleRows(built);
    const prevShift = findPreviousShiftForStation(shiftLogs, stId, sDate, sType);
    if (prevShift) {
      setChainSuccessBanner(
        `Đã kế thừa số cuối từ ca liền trước (${prevShift.shift_date} • ${SHIFT_LABELS[prevShift.shift_type] || prevShift.shift_type}) sang số đầu ca hiện tại.`
      );
    } else {
      setChainSuccessBanner('Đây là ca mở đầu của trạm (chưa có ca trước) — hãy nhập chỉ số Cơ đầu & Điện tử đầu ngày đầu mở cửa.');
    }
  };

  // Nối chỉ số và đơn giá mới cho ca sau 15h thứ Năm
  const handleApplyCutoverPost15h = () => {
    const targetStId = form.station_id || userProfile.station_id || stations[0]?.id || 1;
    const stObj = (stations || []).find((s) => sameStationId(s.id, targetStId)) || null;
    const sched = getStationShiftSchedule(stObj, systemConfig);
    const preShift = (Array.isArray(shiftLogs) ? shiftLogs : []).find(
      (s) =>
        s.shift_date === form.shift_date &&
        String(s.station_id) === String(targetStId) &&
        (s.shift_type === 'CUTOVER_PRE_15H' || s.is_price_change_shift)
    );

    if (preShift && Array.isArray(preShift.nozzle_readings)) {
      setNozzleRows((prev) =>
        prev.map((nz) => {
          const matched = preShift.nozzle_readings.find(
            (pn) =>
              (pn.nozzle_id && String(pn.nozzle_id) === String(nz.nozzle_id)) ||
              (pn.nozzle_code && String(pn.nozzle_code) === String(nz.nozzle_code)) ||
              pn.nozzle_no === nz.nozzle_no
          );
          const newOpenMech = matched ? Number(matched.mech_close ?? nz.mech_open) : nz.mech_open;
          const newOpenElec = matched ? Number(matched.elec_close ?? nz.elec_open) : nz.elec_open;
          const newPrice = nz.is_internal
            ? 0
            : resolveUnitPriceForDateShift(nz.fuel_type, targetStId, form.shift_date, 'CUTOVER_POST_15H', sched.daily_cutoff_time);
          return {
            ...nz,
            mech_open: newOpenMech,
            mech_close: newOpenMech,
            elec_open: newOpenElec,
            elec_close: newOpenElec,
            unit_price: newPrice,
            locked_unit_price: newPrice,
          };
        })
      );
      setForm((prev) => ({
        ...prev,
        shift_type: 'CUTOVER_POST_15H',
        is_price_change_shift: true,
      }));
    } else {
      refreshNozzlePricesOnly(targetStId, form.shift_date, 'CUTOVER_POST_15H', sched.daily_cutoff_time);
      setForm((prev) => ({
        ...prev,
        shift_type: 'CUTOVER_POST_15H',
        is_price_change_shift: true,
      }));
    }
  };

  // Mở Modal tạo ca mới — dựng danh sách vòi bơm từ pump_nozzles thực tế + kế thừa số cuối ca trước + đúng cấu hình trạm
  const handleOpenCreateModal = () => {
    const targetStId = userProfile.station_id || form.station_id || stations[0]?.id || '';
    const stObj = (stations || []).find((s) => sameStationId(s.id, targetStId)) || null;
    const sched = getStationShiftSchedule(stObj, systemConfig);
    const targetDate = form.shift_date || getTodayVN();
    const targetType = 'CA_NGAY';
    const lastShiftOfStation = findPreviousShiftForStation(shiftLogs, targetStId, targetDate, targetType);
    const builtRows = buildShiftNozzlesForStation({
      stationId: targetStId,
      pumpNozzles,
      tanks: tankBaremTables,
      shiftLogs,
      shiftDate: targetDate,
      shiftType: targetType,
      shiftTimestamp: computeShiftPriceTimestamp(targetDate, targetType, sched.daily_cutoff_time),
      getRetailPriceAt,
      currentRetailPrices,
      isSupabase: isSupabaseMode(),
      localFallbackTemplate: DEFAULT_NOZZLE_TEMPLATE,
    });
    setEditingShiftId(null);
    setChainSuccessBanner('');
    setPulledB2bNotice('');
    setPulledPickupIds([]);
    setCreditRows([{ customer_id: '', vehicle_plate: '', fuel_type: 'DO_005S', volume_liters: 0, amount: 0 }]);
    setNozzleRows(builtRows);
    setLubeRows(
      sched.sells_lubricants
        ? [
            { id: 1, lube_name: 'Dầu nhớt Castrol Power 1 (Lon 1L)', quantity: 0, unit_price: 102540 },
            { id: 2, lube_name: 'Nhớt N68 (Lít)', quantity: 0, unit_price: 56000 },
          ]
        : []
    );
    setForm((prev) => ({
      ...prev,
      station_id: targetStId,
      shift_type: targetType,
      is_price_change_shift: false,
      seller_name: sched.default_manager_name || prev.seller_name || userProfile?.full_name || '',
      opening_cash_balance: lastShiftOfStation ? Number(lastShiftOfStation.cash_handed_over || 0) : 0,
      cash_collected: '',
      qr_transfer_collected: '',
      customer_bank_transfer: '',
      pos_card_collected: '',
      b2b_credit_sales: '',
      bank_deposited: 0,
      discrepancy_reason: '',
    }));
    setShowCreateModal(true);
  };

  const handleOpenEditShift = (shift) => {
    if (!shift) return;
    setEditingShiftId(shift.id);
    setForm({
      station_id: shift.station_id || '',
      seller_name: shift.seller_name || shift.manager_name || userProfile?.full_name || '',
      shift_date: String(shift.shift_date || shift.date || getTodayVN()).slice(0, 10),
      shift_type: shift.shift_type || 'CA_NGAY',
      is_price_change_shift: Boolean(shift.is_price_change_shift),
      opening_cash_balance: Number(shift.opening_cash_balance || 0),
      cash_collected: shift.cash_collected ?? '',
      qr_transfer_collected: shift.qr_collected ?? shift.customer_bank_transfer ?? '',
      customer_bank_transfer: shift.qr_collected ?? shift.customer_bank_transfer ?? '',
      pos_card_collected: shift.pos_collected ?? shift.pos_card_collected ?? '',
      b2b_credit_sales: shift.credit_sales_amount ?? '',
      discrepancy_reason: shift.discrepancy_reason || '',
      pump_calibration_amount: Number(shift.pump_calibration_amount || 0),
      shift_expense_amount: Number(shift.shift_expense_amount || 0),
      debt_collected_amount: Number(shift.debt_collected_amount || 0),
      bank_deposited: shift.bank_deposited ?? '',
      deposit_receipt_img: '',
      mech_meter_img: '',
      note: shift.note || '',
    });
    setNozzleRows(
      Array.isArray(shift.nozzle_readings) && shift.nozzle_readings.length > 0
        ? shift.nozzle_readings.map((nz) => ({ ...nz }))
        : buildShiftNozzlesForStation({
            stationId: shift.station_id,
            pumpNozzles,
            tanks: tankBaremTables,
            shiftLogs,
            getRetailPriceAt,
            currentRetailPrices,
            isSupabase: isSupabaseMode(),
            localFallbackTemplate: DEFAULT_NOZZLE_TEMPLATE,
          })
    );
    setLubeRows(
      Array.isArray(shift.lube_sales) && shift.lube_sales.length > 0
        ? shift.lube_sales.map((l, idx) => ({ ...l, id: l.id || idx + 1 }))
        : [
            { id: 1, lube_name: 'Dầu nhớt Castrol Power 1 (Lon 1L)', quantity: 0, unit_price: 102540 },
            { id: 2, lube_name: 'Nhớt N68 (Lít)', quantity: 0, unit_price: 56000 },
          ]
    );
    setCreditRows(
      Array.isArray(shift.shift_credit_items) && shift.shift_credit_items.length > 0
        ? shift.shift_credit_items.map((c) => ({ ...c }))
        : [{ customer_id: '', vehicle_plate: '', fuel_type: 'RON95_III', volume_liters: 0, amount: 0 }]
    );
    setShowCreateModal(true);
  };

  const handleDeleteShift = async (shift) => {
    if (!shift || deletingShiftId) return;
    const reason = window.prompt(
      `Nhập lý do XÓA ca chốt ${shift.shift_code || ''} (${shift.station_code} ngày ${shift.shift_date})?\nLưu ý: Hệ thống sẽ tự hoàn trả lít đã trừ về tồn bồn và lưu nhật ký kiểm toán.`,
      'Nhập sai số liệu giao ca M16'
    );
    if (reason === null) return;
    setDeletingShiftId(shift.id);
    setErrorBanner('');
    try {
      const res = await deleteShiftLog(shift.id, reason);
      if (res?.error || res?.blocked) {
        setErrorBanner(String(res.message || 'Không thể xóa ca chốt M16.'));
        return;
      }
      setConfirmSuccessBanner(
        `Đã xóa ca ${shift.shift_code || ''} (${shift.station_code} ngày ${shift.shift_date}) và hoàn trả tồn bồn thành công.`
      );
      setTimeout(() => setConfirmSuccessBanner(''), 5500);
    } finally {
      setDeletingShiftId(null);
    }
  };

  const handleUpdateNozzleRow = (idx, field, val) => {
    setNozzleRows((prev) =>
      prev.map((row, i) => (i === idx ? { ...row, [field]: val } : row))
    );
  };

  const handleAddNozzleRow = () => {
    const targetStId = form.station_id || userProfile.station_id || stations[0]?.id || 1;
    const nextPump = (nozzleRows.length > 0 ? Math.max(...nozzleRows.map((n) => Number(n.pump_no || 0))) : 0) + 1;
    const nextNozzle = (nozzleRows.length > 0 ? Math.max(...nozzleRows.map((n) => Number(n.nozzle_no || 0))) : 0) + 1;
    const defaultPrice = Number(getStationRetailPrice ? getStationRetailPrice('RON95_III', targetStId) : currentRetailPrices.RON95_III || 21150);
    setNozzleRows((prev) => [
      ...prev,
      {
        pump_no: nextPump,
        nozzle_no: nextNozzle,
        fuel_type: 'RON95_III',
        fuel_label: `Xăng RON 95-III (Trụ ${nextPump} - Vòi ${nextNozzle})`,
        is_internal: false,
        mech_open: 0,
        mech_close: 0,
        elec_open: 0,
        elec_close: 0,
        venting_liters: 0,
        calibration_return_liters: 0,
        calibration_note: '',
        unit_price: defaultPrice,
      },
    ]);
  };

  const handleCreateSubmit = async (e) => {
    e.preventDefault();
    if (isSavingShift) return;

    if (meterValidationIssues.errors.length > 0) {
      setErrorBanner(`Sai chỉ số đồng hồ: ${meterValidationIssues.errors[0]}. Vui lòng kiểm tra lại trước khi lưu.`);
      return;
    }

    if (liveShiftCalc.isMajorDiscrepancy && !form.discrepancy_reason?.trim()) {
      setErrorBanner(
        `Cảnh báo lệch dòng tiền 4 kênh: ${liveShiftCalc.balanceDiff > 0 ? '+' : ''}${formatVND(
          liveShiftCalc.balanceDiff
        )} ₫. Vui lòng nhập giải trình lý do chênh lệch hoặc bấm "Điền khớp doanh thu" trước khi lưu ca.`
      );
      return;
    }

    const enrichedCreditItems = creditRows
      .filter((c) => Number(c.amount) > 0)
      .map((c) => {
        const custObj = availableCreditCustomers.find((k) => String(k.id) === String(c.customer_id));
        return {
          ...c,
          company_name: custObj?.company_name || 'Khách hàng công nợ B2B',
        };
      });

    const {
      deposit_receipt_img: _dropDepImg,
      mech_meter_img: _dropMechImg,
      ...cleanFormPayload
    } = form;

    const targetStId = userProfile.station_id || form.station_id;
    const shiftPayload = {
      ...cleanFormPayload,
      station_id: targetStId,
      shift_time_label: buildShiftTimeLabel(
        form.shift_date,
        form.shift_type,
        activeStationSchedule.daily_cutoff_time,
        activeStationSchedule.thursday_price_cutover_time
      ),
      fuel_revenue: liveShiftCalc.fuelRevenue,
      lube_revenue: liveShiftCalc.lubeRevenue,
      egas_revenue: liveShiftCalc.totalGrossRevenue,
      credit_sales_amount: liveShiftCalc.totalCreditInShift,
      cash_handed_over: Math.max(0, liveShiftCalc.closingRetainedCash),
      cash_collected: liveShiftCalc.cashCollected,
      qr_transfer_collected: liveShiftCalc.qrCollected,
      pos_card_collected: liveShiftCalc.posCollected,
      b2b_credit_sales: liveShiftCalc.b2bCredit,
      total_4_channels: liveShiftCalc.total4Channels,
      balance_diff: liveShiftCalc.balanceDiff,
      discrepancy_reason: form.discrepancy_reason || '',
      nozzle_readings: liveShiftCalc.computedNozzles,
      lube_sales: liveShiftCalc.computedLubes,
      shift_credit_items: enrichedCreditItems,
      deposit_receipt_file: pendingDepositReceiptFile,
      mech_meter_file: pendingMechMeterFile,
    };

    setIsSavingShift(true);
    try {
      const saved = editingShiftId
        ? await editShiftLog(editingShiftId, shiftPayload)
        : await createShiftLog(shiftPayload, reportFile);

      if (saved?.blocked || saved?.error) {
        setErrorBanner(String(saved.message || 'Không thể lưu ca chốt M16.').replace(/!+$/g, '.'));
        return;
      }

      // Gắn shift_log_id cho các phiếu lấy hàng B2B đã kéo vào ca này (chống kéo trùng ở ca hôm sau)
      const savedShiftId = saved?.id || editingShiftId || null;
      const idsToLink = Array.from(
        new Set([
          ...pulledPickupIds,
          ...creditRows.map((c) => c.pickup_id).filter(Boolean),
        ])
      );
      if (savedShiftId && idsToLink.length > 0) {
        await linkPickupsToShiftRemote(idsToLink, savedShiftId);
      }
      setPulledPickupIds([]);
      setPulledB2bNotice('');

      setErrorBanner('');
      clearPendingShiftPhotos();
      setReportFile(null);

      // Chế độ NỐI ĐUÔI TỰ ĐỘNG: Lưu xong giữ nguyên modal, nối Cơ cuối -> Cơ đầu, ĐT cuối -> ĐT đầu & tự nhảy sang ca kế tiếp
      if (!editingShiftId && continueNextAfterSaveRef.current) {
        continueNextAfterSaveRef.current = false;
        const savedDate = form.shift_date;
        const savedType = form.shift_type;
        const nextShift = computeNextSequentialShift({
          shiftDate: savedDate,
          shiftType: savedType,
          dailyCutoffTime: activeStationSchedule.daily_cutoff_time,
          thursdayCutoverTime: activeStationSchedule.thursday_price_cutover_time,
        });
        const chainedNozzles = (liveShiftCalc.computedNozzles || nozzleRows).map((nz) => {
          const nextOpenMech = Number(nz.mech_close ?? nz.mech_open ?? 0);
          const nextOpenElec = Number(nz.elec_close ?? nz.elec_open ?? 0);
          const nextPrice = nz.is_internal
            ? 0
            : resolveUnitPriceForDateShift(
                nz.fuel_type,
                targetStId,
                nextShift.shiftDate,
                nextShift.shiftType,
                activeStationSchedule.daily_cutoff_time
              );
          return {
            ...nz,
            mech_open: nextOpenMech,
            mech_close: nextOpenMech,
            elec_open: nextOpenElec,
            elec_close: nextOpenElec,
            venting_liters: 0,
            calibration_return_liters: 0,
            calibration_note: '',
            unit_price: nextPrice > 0 ? nextPrice : nz.unit_price,
            locked_unit_price: nextPrice > 0 ? nextPrice : nz.unit_price,
          };
        });
        setNozzleRows(chainedNozzles);
        setCreditRows([{ customer_id: '', vehicle_plate: '', fuel_type: 'RON95_III', volume_liters: 0, amount: 0 }]);
        setForm((prev) => ({
          ...prev,
          shift_date: nextShift.shiftDate,
          shift_type: nextShift.shiftType,
          is_price_change_shift: nextShift.isPriceChange,
          opening_cash_balance: Math.max(0, liveShiftCalc.closingRetainedCash),
          cash_collected: '',
          qr_transfer_collected: '',
          customer_bank_transfer: '',
          pos_card_collected: '',
          b2b_credit_sales: '',
          bank_deposited: 0,
          shift_expense_amount: 0,
          debt_collected_amount: 0,
          discrepancy_reason: '',
          note: '',
        }));
        setChainSuccessBanner(
          `✓ Đã lưu ca ${savedDate}! Đã tự nối chỉ số cuối sang ĐẦU CA kế tiếp: ${nextShift.label} — bạn chỉ cần nhập số Cơ cuối & Điện tử cuối!`
        );
        return;
      }

      continueNextAfterSaveRef.current = false;
      setShowCreateModal(false);
      setEditingShiftId(null);
      setChainSuccessBanner('');
      if (editingShiftId) {
        setConfirmSuccessBanner('Đã cập nhật số liệu ca chốt M16 và tự đồng bộ lại tồn bồn trên Supabase.');
        setTimeout(() => setConfirmSuccessBanner(''), 5000);
      }
    } finally {
      setIsSavingShift(false);
    }
  };

  // Nén ảnh hiện trường < 100KB trong RAM (không lưu Base64 hay blob: vào form payload)
  const handleImageUpload = async (e, field) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      let preparedFile = file;
      if (typeof compressFieldImage === 'function' && file.type?.startsWith('image/')) {
        const compressed = await compressFieldImage(file, 1000, 0.7);
        if (compressed && compressed.size > 0) {
          preparedFile = new File([compressed], file.name.replace(/\.[^.]+$/, '.webp'), {
            type: compressed.type || 'image/webp',
          });
        }
      }
      const tempPreview = URL.createObjectURL(preparedFile);
      if (field === 'deposit_receipt_img') {
        setPendingDepositReceiptFile(preparedFile);
        setDepositPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return tempPreview;
        });
      } else if (field === 'mech_meter_img') {
        setPendingMechMeterFile(preparedFile);
        setMechPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return tempPreview;
        });
      }
    } catch (err) {
      console.warn('[ShiftLogs] Lỗi nén ảnh tạm:', err);
      setErrorBanner('Không thể xử lý ảnh đính kèm. Vui lòng chọn ảnh hợp lệ dưới 5MB.');
    }
  };

  // Kế toán / Giám đốc xác nhận nộp tiền ngân hàng hoặc nhập quỹ VP (nối thẳng confirmCashDeposit)
  const handleConfirmDepositSubmit = async (e) => {
    e.preventDefault();
    if (!confirmingShift) return;
    const defaultPending = confirmingDeposit ? Number(confirmingDeposit.amount || 0) : Number(confirmingShift.bank_deposited || 0);
    const finalAmount = confirmedDepositAmount ? Number(confirmedDepositAmount) : defaultPending;
    try {
      if (confirmingDeposit && typeof confirmCashDeposit === 'function') {
        await confirmCashDeposit({
          depositId: confirmingDeposit.id,
          expectedVersion: confirmingDeposit.version || 1,
          decision: 'CONFIRMED',
          confirmedAmount: finalAmount,
          destinationType: depositDestination,
          targetAccountCode: depositDestination === 'OFFICE_CASH' ? '1111-VP' : targetBank,
          note: `Xác nhận nộp tiền ca ${confirmingShift.station_code} (${confirmingShift.shift_date})`,
        });
      } else {
        await confirmShiftBankDeposit(confirmingShift.id, depositDestination, targetBank, finalAmount);
      }
      setConfirmSuccessBanner(
        depositDestination === 'OFFICE_CASH'
          ? `Đã xác nhận nhập Quỹ tiền mặt Văn phòng (1111-VP) cho ca ${confirmingShift.station_code} ngày ${confirmingShift.shift_date} số tiền ${formatVND(finalAmount)} ₫.`
          : `Đã xác nhận tiền nộp vào Ngân hàng (${targetBank}) cho ca ${confirmingShift.station_code} ngày ${confirmingShift.shift_date} số tiền ${formatVND(finalAmount)} ₫.`
      );
      setConfirmingShift(null);
      setConfirmingDeposit(null);
      setTimeout(() => setConfirmSuccessBanner(''), 7000);
    } catch (err) {
      setErrorBanner(err?.message || 'Lỗi xác nhận nộp tiền.');
    }
  };

  // Xuất file CSV Sổ Quỹ Mẫu M16 & Giao ca
  const handleExportM16CSV = () => {
    const headers = [
      'Ngay,Ma Tram,Nguoi Ban Hang,Ca Truc,Ton Quy Dau Ca,Tong Tien Ban Hang (Xang+Nhot),Cong No Ky So,Khach CK Ve Cty,Chi Trong Ca,Khach Tra No Tai Tram,Da Nop Ve Cty,Ton Quy Con Giu Lai Tai Tram',
    ];
    const rows = filteredShifts.map(
      (s) =>
        `"${s.shift_date}","${s.station_code}","${s.seller_name || s.manager_name}","${s.shift_type}",${s.opening_cash_balance || 0},${s.egas_revenue},${s.credit_sales_amount},${s.customer_bank_transfer || 0},${s.shift_expense_amount || 0},${s.debt_collected_amount || 0},${s.bank_deposited},${s.cash_handed_over}`
    );
    const csvContent = 'data:text/csv;charset=utf-8,\uFEFF' + [headers, ...rows].join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    const companySlug = (systemConfig?.companyLegal?.shortName || 'PetroERP').replace(/\s+/g, '_');
    link.setAttribute('download', `So_Quy_M16_Giao_Ca_${companySlug}_${getTodayVN()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // ===============================================================
  // LOGIC ĐỐI CHIẾU 3 CHIỀU EGAS & HĐĐT THEO NGÀY (THÔNG TƯ 99)
  // ===============================================================
  const selectedReconStation = useMemo(() => {
    return (
      (stations || []).find((s) => sameStationId(s.id, reconStationId)) ||
      (stations || [])[0] || {
        id: reconStationId,
        station_code: '',
        name: 'Cửa Hàng Xăng Dầu',
      }
    );
  }, [stations, reconStationId]);

  const currentRecon = useMemo(() => {
    return (dailyReconciliations || []).find(
      (r) =>
        r.date === reconDate &&
        sameStationId(r.station_id, reconStationId)
    );
  }, [dailyReconciliations, reconDate, reconStationId]);

  const shiftsOfDay = useMemo(() => {
    return (shiftLogs || []).filter(
      (s) =>
        sameStationId(s.station_id, reconStationId) &&
        s.shift_date === reconDate
    );
  }, [shiftLogs, reconStationId, reconDate]);

  const m16Summary = useMemo(() => {
    const fuelMap = {};
    let totalLiters = 0;
    let totalFuelAmount = 0;
    let lubeRevenue = 0;
    let cashCollected = 0;
    let bankTransferAmount = 0;
    let creditB2bAmount = 0;

    shiftsOfDay.forEach((s) => {
      lubeRevenue += Number(s.lube_revenue || 0);
      cashCollected += Number(s.cash_handed_over || 0);
      bankTransferAmount += Number(s.customer_bank_transfer || 0);
      creditB2bAmount += Number(s.credit_sales_amount || 0);

      (s.nozzle_readings || []).forEach((nz) => {
        if (nz.is_internal) return;
        const ft = nz.fuel_type;
        if (!fuelMap[ft]) {
          fuelMap[ft] = {
            fuel_type: ft,
            fuel_name:
              ft === 'RON95_III'
                ? 'Xăng E10 RON 95-III'
                : ft === 'RON95_V'
                ? 'Xăng E10 RON 95-V'
                : ft === 'E5_RON92'
                ? 'Xăng E5 RON 92'
                : ft === 'DO_0001S' || ft === 'DO-0001S'
                ? 'Dầu Điêzen 0,001S Mức 5'
                : 'Dầu DO 0.05S-II',
            liters: 0,
            calibration_return_liters: 0,
            amount: 0,
            unit_price: nz.unit_price || 0,
          };
        }
        fuelMap[ft].liters += Number(nz.sold_liters || 0);
        fuelMap[ft].calibration_return_liters += Number(nz.calibration_return_liters || 0);
        fuelMap[ft].amount += Number(nz.amount || 0);
        totalLiters += Number(nz.sold_liters || 0);
        totalFuelAmount += Number(nz.amount || 0);
      });
    });

    return {
      shift_ids: shiftsOfDay.map((s) => s.id),
      shifts: shiftsOfDay,
      fuels: Object.values(fuelMap),
      total_liters: Number(totalLiters.toFixed(3)),
      total_fuel_amount: Math.round(totalFuelAmount),
      lube_revenue: Math.round(lubeRevenue),
      total_m16_revenue: Math.round(totalFuelAmount + lubeRevenue),
      cash_collected: Math.round(cashCollected),
      bank_transfer_amount: Math.round(bankTransferAmount),
      credit_b2b_amount: Math.round(creditB2bAmount),
    };
  }, [shiftsOfDay]);

  const activeEgasInvoices = useMemo(() => {
    if (localEgasInvoices && localEgasInvoices.length > 0) {
      return localEgasInvoices;
    }
    if (currentRecon?.egas_invoices && currentRecon.egas_invoices.length > 0) {
      return currentRecon.egas_invoices;
    }
    if (m16Summary.fuels.length > 0) {
      const reconVatPolicy = resolveRetailFuelVatPolicy(reconDate, systemConfig?.accountingTax);
      return m16Summary.fuels.map((f) => {
        const liters = f.liters;
        const total = f.amount;
        const split = splitGrossAmountForVat(total, reconVatPolicy);
        const vatRate = split.vatRate;
        const preTax = split.preTax;
        const vat = split.vatAmount;
        return {
          fuel_type: f.fuel_type,
          fuel_name: f.fuel_name,
          invoice_count: Math.max(1, Math.round(liters / 8)),
          liters: liters,
          pre_tax_amount: preTax,
          vat_rate: vatRate,
          vat_amount: vat,
          total_amount: total,
          retail_part: Math.max(0, total - (m16Summary.credit_b2b_amount || 0)),
          b2b_part: m16Summary.credit_b2b_amount || 0,
          cash_part: Math.max(
            0,
            total - (m16Summary.bank_transfer_amount || 0) - (m16Summary.credit_b2b_amount || 0)
          ),
          qr_part: m16Summary.bank_transfer_amount || 0,
        };
      });
    }
    return [
      {
        fuel_type: 'RON95_III',
        fuel_name: 'Xăng E10 RON 95-III',
        invoice_count: 0,
        liters: 0,
        pre_tax_amount: 0,
        vat_rate: 10,
        vat_amount: 0,
        total_amount: 0,
        retail_part: 0,
        b2b_part: 0,
        cash_part: 0,
        qr_part: 0,
      },
      {
        fuel_type: 'DO_005S',
        fuel_name: 'Dầu DO 0.05S-II',
        invoice_count: 0,
        liters: 0,
        pre_tax_amount: 0,
        vat_rate: 10,
        vat_amount: 0,
        total_amount: 0,
        retail_part: 0,
        b2b_part: 0,
        cash_part: 0,
        qr_part: 0,
      },
      {
        fuel_type: 'DO_0001S',
        fuel_name: 'Dầu Điêzen 0,001S Mức 5',
        invoice_count: 0,
        liters: 0,
        pre_tax_amount: 0,
        vat_rate: 10,
        vat_amount: 0,
        total_amount: 0,
        retail_part: 0,
        b2b_part: 0,
        cash_part: 0,
        qr_part: 0,
      },
    ];
  }, [localEgasInvoices, currentRecon, m16Summary, reconDate, systemConfig?.accountingTax]);

  const varianceData = useMemo(() => {
    const egasTotalLiters = activeEgasInvoices.reduce((s, i) => s + Number(i.liters || 0), 0);
    const egasTotalAmount = activeEgasInvoices.reduce((s, i) => s + Number(i.total_amount || 0), 0);
    const egasPreTax = activeEgasInvoices.reduce((s, i) => s + Number(i.pre_tax_amount || 0), 0);
    const egasVat = activeEgasInvoices.reduce((s, i) => s + Number(i.vat_amount || 0), 0);
    const egasRetail = activeEgasInvoices.reduce((s, i) => s + Number(i.retail_part || 0), 0);
    const egasB2b = activeEgasInvoices.reduce((s, i) => s + Number(i.b2b_part || 0), 0);

    const m16Liters = m16Summary.total_liters;
    const m16Amount = m16Summary.total_m16_revenue;
    const m16Cash = m16Summary.cash_collected;
    const m16Qr = m16Summary.bank_transfer_amount;
    const m16Credit = m16Summary.credit_b2b_amount;

    const diffLiters = Number((egasTotalLiters - m16Liters).toFixed(3));
    const diffLitersPct = m16Liters > 0 ? Number(((diffLiters / m16Liters) * 100).toFixed(3)) : 0;
    const diffAmount = egasTotalAmount - m16Amount;

    const retailReceived = m16Cash + m16Qr;
    const cashDiff = retailReceived - egasRetail;

    const cfg = systemConfig?.accountingTax?.egasReconcileConfig || {};
    const maxCashDiff = Number(cfg.maxCashDiffPerDay ?? 20000);
    const literTolerance = Number(cfg.literTolerance ?? 0.05);

    const isLiterMatch = Math.abs(diffLiters) === 0;
    const isLiterAcceptable = Math.abs(diffLiters) <= literTolerance;
    const isCashMatch = Math.abs(cashDiff) === 0;
    const isCashAcceptable = Math.abs(cashDiff) <= maxCashDiff;

    let statusLabel = 'Khớp hoàn toàn';
    if (cashDiff > 0) {
      statusLabel = `Thừa tiền lẻ làm tròn (+${new Intl.NumberFormat('vi-VN').format(cashDiff)} ₫)`;
    } else if (cashDiff < 0) {
      if (Math.abs(cashDiff) <= maxCashDiff) {
        statusLabel = `Thiếu tiền trong định mức (${new Intl.NumberFormat('vi-VN').format(cashDiff)} ₫)`;
      } else {
        statusLabel = `Thiếu tiền vượt định mức (${new Intl.NumberFormat('vi-VN').format(cashDiff)} ₫)`;
      }
    }

    return {
      egasTotalLiters: Number(egasTotalLiters.toFixed(3)),
      egasTotalAmount,
      egasPreTax,
      egasVat,
      egasRetail,
      egasB2b,
      m16Liters,
      m16Amount,
      m16Cash,
      m16Qr,
      m16Credit,
      diffLiters,
      diffLitersPct,
      diffAmount,
      cashDiff,
      isLiterMatch,
      isLiterAcceptable,
      isCashMatch,
      isCashAcceptable,
      statusLabel,
      maxCashDiff,
      literTolerance,
    };
  }, [activeEgasInvoices, m16Summary, systemConfig]);

  const relatedJournalEntries = useMemo(() => {
    if (!currentRecon?.journal_entry_id) return [];
    return (manualJournalEntries || []).filter(
      (e) => e.voucher_no === currentRecon.journal_entry_id || (e.id && e.id.includes(currentRecon.id))
    );
  }, [currentRecon, manualJournalEntries]);

  const handleUpdateEgasRow = (fuelType, field, val) => {
    if (currentRecon?.doc_status === 'POSTED') return;
    const nextList = activeEgasInvoices.map((inv) => {
      if (inv.fuel_type === fuelType) {
        const updated = { ...inv, [field]: val };
        if (field === 'liters' || field === 'pre_tax_amount' || field === 'vat_amount') {
          const pre = field === 'pre_tax_amount' ? Number(val || 0) : Number(updated.pre_tax_amount || 0);
          const vat = field === 'vat_amount' ? Number(val || 0) : Number(updated.vat_amount || 0);
          updated.total_amount = Math.round(pre + vat);
          updated.retail_part = Math.max(0, updated.total_amount - Number(updated.b2b_part || 0));
        }
        return updated;
      }
      return inv;
    });
    setLocalEgasInvoices(nextList);
  };

  const handleImportEgasFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const bstr = evt.target.result;
        const wb = XLSX.read(bstr, { type: 'binary' });
        const wsname = wb.SheetNames[0];
        const ws = wb.Sheets[wsname];
        const data = XLSX.utils.sheet_to_json(ws, { header: 1 });

        if (!Array.isArray(data) || data.length < 2) {
          setErrorBanner('File Excel không có dữ liệu hợp lệ.');
          return;
        }

        const parsedFuels = [];
        for (let i = 1; i < data.length; i++) {
          const row = data[i];
          if (!row || row.length === 0) continue;
          const fuelNameOrCode = String(row[0] || row[1] || '').trim();
          if (!fuelNameOrCode) continue;

          let fuelType = 'RON95_III';
          if (
            fuelNameOrCode.toLowerCase().includes('do') ||
            fuelNameOrCode.toLowerCase().includes('dầu')
          ) {
            fuelType = 'DO_005S';
          } else if (/(?:95|e10).*(?:muc\s*5|mức\s*5|-v\b|\bv\b)/i.test(fuelNameOrCode)) {
            fuelType = 'RON95_V';
          } else if (fuelNameOrCode.toLowerCase().includes('e5')) {
            fuelType = 'E5_RON92';
          }

          const invCount = Number(row[2] || row[1] || 1) || 1;
          const liters = Number(row[3] || row[2] || 0) || 0;
          const preTax = Math.round(Number(row[4] || row[3] || 0)) || 0;
          const vat = Math.round(Number(row[5] || row[4] || 0)) || 0;
          const total = Math.round(Number(row[6] || row[5] || preTax + vat)) || 0;
          const retail = Math.round(Number(row[7] || total)) || total;
          const b2b = Math.round(Number(row[8] || 0)) || 0;

          if (liters > 0 || total > 0) {
            parsedFuels.push({
              fuel_type: fuelType,
              fuel_name:
                fuelType === 'DO_005S'
                  ? 'Dầu DO 0,05S-II'
                  : fuelType === 'RON95_V'
                  ? 'Xăng E10 RON 95-V'
                  : fuelType === 'E5_RON92'
                  ? 'Xăng E5 RON 92'
                  : 'Xăng E10 RON 95-III',
              invoice_count: invCount,
              liters: liters,
              pre_tax_amount: preTax,
              vat_rate: 10,
              vat_amount: vat,
              total_amount: total,
              retail_part: retail,
              b2b_part: b2b,
              cash_part: retail,
              qr_part: 0,
            });
          }
        }

        if (parsedFuels.length > 0) {
          setLocalEgasInvoices(parsedFuels);
          setErrorBanner('');
          setReconActionMsg(`Đã import thành công ${parsedFuels.length} dòng hàng từ file EGAS.`);
          setTimeout(() => setReconActionMsg(''), 5000);
        } else {
          setErrorBanner('Không tìm thấy dòng dữ liệu xăng dầu hợp lệ trong file.');
        }
      } catch (err) {
        console.error('Lỗi khi đọc file EGAS:', err);
        setErrorBanner('Lỗi định dạng file: ' + err.message);
      }
    };
    reader.readAsBinaryString(file);
    e.target.value = '';
  };

  const handleDownloadEgasTemplate = () => {
    downloadEgasTemplate(systemConfig?.companyLegal, reconDate);
  };

  const handlePullFromMInvoiceToReconcile = () => {
    if (typeof getFuelSalesInvoicesForReconcile !== 'function') return;
    const res = getFuelSalesInvoicesForReconcile(reconDate, reconStationId);
    if (!res || !res.lines || res.lines.length === 0) {
      setErrorBanner(`Không tìm thấy hóa đơn xăng dầu ACTIVE_EGAS cho ngày ${reconDate} tại trạm này. Vui lòng kéo từ M-Invoice trước.`);
      return;
    }
    setErrorBanner('');
    setLocalEgasInvoices(res.lines);
    setReconActionMsg(
      `Đã nạp thành công sản lượng ${res.lines.length} mặt hàng xăng dầu từ HĐĐT M-Invoice (${res.total_invoices} hóa đơn).`
    );
    setTimeout(() => setReconActionMsg(''), 7000);
  };

  const hasPostedMInvoice = useMemo(() => {
    return (Array.isArray(salesInvoices) ? salesInvoices : []).some(
      (inv) =>
        inv.invoice_date === reconDate &&
        sameStationId(inv.station_id, reconStationId) &&
        inv.posted_to_ledger === true
    );
  }, [salesInvoices, reconDate, reconStationId]);

  const handleSaveDraftReconciliation = async () => {
    try {
      const reconId = currentRecon?.id || `REC-${selectedReconStation.station_code || reconStationId}-${reconDate.replace(/-/g, '')}`;

      await saveDailyReconciliation(
        {
          id: reconId,
          date: reconDate,
          station_id: reconStationId,
          station_code: selectedReconStation.station_code || selectedReconStation.code || '',
          station_name: selectedReconStation.name || selectedReconStation.station_name,
          status: 'DRAFT',
          doc_status: 'DRAFT',
          m16_summary: m16Summary,
          egas_invoices: activeEgasInvoices,
          variance_summary: varianceData,
          notes: reconNotes || currentRecon?.notes || '',
        },
        userProfile
      );

      setLocalEgasInvoices(null);
      setErrorBanner('');
      setReconActionMsg('Đã lưu bản nháp đối chiếu.');
      setTimeout(() => setReconActionMsg(''), 5000);
    } catch (err) {
      setErrorBanner(String(err.message || 'Lỗi khi lưu đối chiếu.').replace(/!+$/g, '.'));
    }
  };

  const handlePostReconciliation = async () => {
    if (!['DIRECTOR', 'ACCOUNTANT'].includes(userProfile?.role_code)) {
      setErrorBanner('Chỉ Giám đốc hoặc Kế toán mới có quyền Chốt đối chiếu và Sinh bút toán TT99.');
      return;
    }

    if (isPeriodLocked(reconDate)) {
      setErrorBanner(`Kỳ ngày ${reconDate} đã bị khóa sổ kế toán (lockDate). Không thể chốt.`);
      return;
    }

    try {
      const reconId = currentRecon?.id || `REC-${selectedReconStation.station_code || reconStationId}-${reconDate.replace(/-/g, '')}`;

      await saveDailyReconciliation(
        {
          id: reconId,
          date: reconDate,
          station_id: reconStationId,
          station_code: selectedReconStation.station_code || selectedReconStation.code || '',
          station_name: selectedReconStation.name || selectedReconStation.station_name,
          status: 'DRAFT',
          doc_status: 'DRAFT',
          m16_summary: m16Summary,
          egas_invoices: activeEgasInvoices,
          variance_summary: varianceData,
          notes: reconNotes || currentRecon?.notes || '',
        },
        userProfile
      );

      const res = await postDailyReconciliation(reconId, {}, userProfile);
      setLocalEgasInvoices(null);
      setErrorBanner('');
      setReconActionMsg(
        `Đã chốt đối chiếu và ghi sổ bút toán kép TT99. Số chứng từ: ${res.voucherNo} (${res.entriesCount} định khoản)`
      );
      setTimeout(() => setReconActionMsg(''), 7000);
    } catch (err) {
      setErrorBanner(String(err.message || 'Lỗi khi chốt đối chiếu.').replace(/!+$/g, '.'));
    }
  };

  return (
    <div className="space-y-4">
      {/* Banner thông báo duyệt Báo Có thành công */}
      {confirmSuccessBanner && (
        <div className="px-4 py-3 rounded-[var(--radius-md)] bg-[var(--ok-soft)] border border-[var(--ok)]/25 text-xs font-medium text-[var(--ok)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <i className="ph ph-check-circle text-base shrink-0"></i>
            <span>{confirmSuccessBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setConfirmSuccessBanner('')}
            className="text-[var(--ok)] hover:opacity-80 cursor-pointer"
          >
            <i className="ph ph-x text-sm"></i>
          </button>
        </div>
      )}

      {/* Banner thông báo lỗi / cảnh báo nghiệp vụ */}
      {errorBanner && (
        <div className="px-4 py-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-xs font-medium text-[var(--flame)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <i className="ph ph-warning-circle text-base shrink-0"></i>
            <span>{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner('')}
            className="text-[var(--flame)] hover:opacity-80 cursor-pointer"
          >
            <i className="ph ph-x text-sm"></i>
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.02em] text-[var(--ink)]">
            {activeMainTab === 'm16' ? 'Chốt ca M16' : 'Đối chiếu 3 chiều'}
          </h1>
          <p className="text-[13px] text-[var(--ink-2)] mt-0.5">
            {activeMainTab === 'm16'
              ? 'Theo dõi chỉ số đồng hồ cơ, điện tử từng vòi bơm và sổ quỹ tiền mặt M16'
              : 'Đối chiếu 3 chiều giữa ca trực M16, dữ liệu EGAS và Hóa đơn điện tử'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={isMobileQuickMode ? 'secondary' : 'secondary'}
            onClick={() => setIsMobileQuickMode((prev) => !prev)}
            className={isMobileQuickMode ? '!border-[var(--teal)] !bg-[var(--teal-soft)] !text-[var(--teal)]' : ''}
          >
            <i className={`ph ${isMobileQuickMode ? 'ph-desktop' : 'ph-device-mobile'} text-base`}></i>
            <span>{isMobileQuickMode ? 'Xem bảng PC' : 'Chốt ca Mobile'}</span>
          </Button>
          {activeMainTab === 'm16' && (
            <>
              <Button type="button" variant="secondary" onClick={handleExportM16CSV}>
                <i className="ph ph-file-csv text-base text-[var(--ok)]"></i>
                <span>Xuất CSV</span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setQuickPickupAppendToM16(false);
                  setShowQuickPickupModal(true);
                }}
                className="!border-teal-300 !bg-teal-50/70 !text-teal-800 hover:!bg-teal-100"
                title="Nhân viên bán hàng ghi nhanh từng xe B2B vào đổ nợ (đến giờ chốt ca M16 bấm kéo 1 chạm)"
              >
                <i className="ph ph-truck text-base"></i>
                <span>Ghi phiếu lấy hàng B2B</span>
              </Button>
              <Button type="button" variant="primary" onClick={handleOpenCreateModal}>
                <i className="ph ph-plus text-base"></i>
                <span>Lập ca trực</span>
              </Button>
            </>
          )}
          {activeMainTab === 'reconciliation' && (
            <>
              <Button
                type="button"
                variant="secondary"
                onClick={handleDownloadEgasTemplate}
                title="Tải file mẫu Excel chuẩn để nhập hoặc đối chiếu doanh thu EGAS"
              >
                <i className="ph ph-download-simple text-base text-[var(--teal)]"></i>
                <span>Tải mẫu (.xlsx)</span>
              </Button>
              <label className="inline-flex items-center justify-center gap-1.5 px-3 h-8 rounded-[var(--radius-sm)] border border-[var(--line)] bg-[var(--surface)] text-[13px] font-medium text-[var(--ink)] hover:bg-[var(--surface-muted)] transition-colors cursor-pointer whitespace-nowrap">
                <i className="ph ph-file-arrow-up text-base text-[var(--teal)]"></i>
                <span>Import Excel</span>
                <input
                  type="file"
                  accept=".xlsx, .xls, .csv"
                  onChange={handleImportEgasFile}
                  className="hidden"
                />
              </label>
              <Button
                type="button"
                variant="secondary"
                onClick={handlePullFromMInvoiceToReconcile}
                title="Tự động đồng bộ sản lượng xăng dầu từ HĐĐT M-Invoice vào bảng đối chiếu (loại trừ dầu nhớt)"
              >
                <i className="ph ph-lightning text-base text-[var(--teal)]"></i>
                <span>Nạp M-Invoice</span>
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Segmented Control Chuyển Tab */}
      <div className="soft-segmented w-fit">
        <button
          type="button"
          onClick={() => setActiveMainTab('m16')}
          className={`soft-segmented-btn ${activeMainTab === 'm16' ? 'active' : ''}`}
        >
          <i className="ph ph-gas-pump text-base"></i>
          <span>Chốt ca M16</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveMainTab('reconciliation')}
          className={`soft-segmented-btn ${activeMainTab === 'reconciliation' ? 'active' : ''}`}
        >
          <i className="ph ph-scales text-base"></i>
          <span>Đối chiếu EGAS / HĐĐT</span>
        </button>
      </div>

      {/* Banner thông báo hành động đối chiếu */}
      {reconActionMsg && (
        <div className="px-4 py-3 rounded-[var(--radius-md)] bg-[var(--teal-soft)] border border-[var(--teal)]/25 text-xs font-medium text-[var(--teal)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <i className="ph ph-check-circle text-base shrink-0"></i>
            <span>{reconActionMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setReconActionMsg('')}
            className="text-[var(--teal)] hover:opacity-80 cursor-pointer"
          >
            <i className="ph ph-x text-sm"></i>
          </button>
        </div>
      )}

      {/* CHẾ ĐỘ NHẬP NHANH MOBILE CHO CỬA HÀNG TRƯỞNG */}
      {isMobileQuickMode && (
        <div className="space-y-4 p-4 bg-[var(--surface)] border border-[var(--teal)] rounded-[var(--radius-lg)]">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[14px] font-semibold text-[var(--ink)] flex items-center gap-2">
              <i className="ph ph-device-mobile text-base text-[var(--teal)]"></i>
              <span>Bộ công cụ chốt ca hiện trường (Mobile Shift Wizard)</span>
            </h2>
            <Badge tone="teal" variant="soft">
              Mobile Touch Mode
            </Badge>
          </div>

          <MobileShiftWizard setActiveTab={setActiveTab} />
        </div>
      )}

      {activeMainTab === 'm16' && (
        <>
          {/* 4 Summary Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] p-4 border border-[var(--line)]">
              <div className="flex items-center justify-between mb-1.5">
                <span className="erp-label text-[11px] font-medium text-[var(--ink-2)]">
                  Tổng tiền hàng (Xăng + Nhớt)
                </span>
                <i className="ph ph-gas-pump text-[var(--teal)] text-base"></i>
              </div>
              <p className="erp-kpi-value text-[20px] font-semibold text-[var(--ink)] tabular-nums">
                {formatVND(summary.egas)} <span className="text-xs font-normal text-[var(--mute)]">₫</span>
              </p>
              <p className="text-[11px] text-[var(--mute)] mt-1">Cộng tự động từ các vòi bơm & nhớt</p>
            </div>

            <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] p-4 border border-[var(--line)]">
              <div className="flex items-center justify-between mb-1.5">
                <span className="erp-label text-[11px] font-medium text-[var(--ink-2)]">
                  Tiền còn giữ tại két trạm
                </span>
                <i className="ph ph-vault text-[var(--fuel)] text-base"></i>
              </div>
              <p className="erp-kpi-value text-[20px] font-semibold text-[var(--fuel)] tabular-nums">
                {formatVND(summary.cash)} <span className="text-xs font-normal text-[var(--mute)]">₫</span>
              </p>
              <p className="text-[11px] text-[var(--fuel)] mt-1">Số dư tiền mặt thực tế tại trạm</p>
            </div>

            <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] p-4 border border-[var(--line)]">
              <div className="flex items-center justify-between mb-1.5">
                <span className="erp-label text-[11px] font-medium text-[var(--ink-2)]">
                  Đã nộp công ty & Khách CK
                </span>
                <i className="ph ph-bank text-[var(--ok)] text-base"></i>
              </div>
              <p className="erp-kpi-value text-[20px] font-semibold text-[var(--ok)] tabular-nums">
                {formatVND(summary.bank)} <span className="text-xs font-normal text-[var(--mute)]">₫</span>
              </p>
              <p className="text-[11px] text-[var(--mute)] mt-1">Tiền nộp + Khách CK thẳng về công ty</p>
            </div>

            <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] p-4 border border-[var(--line)]">
              <div className="flex items-center justify-between mb-1.5">
                <span className="erp-label text-[11px] font-medium text-[var(--ink-2)]">
                  Phát sinh ký sổ công nợ
                </span>
                <i className="ph ph-notebook text-[var(--ink-2)] text-base"></i>
              </div>
              <p className="erp-kpi-value text-[20px] font-semibold text-[var(--ink)] tabular-nums">
                {formatVND(summary.credit)} <span className="text-xs font-normal text-[var(--mute)]">₫</span>
              </p>
              <Button
                type="button"
                variant="link"
                size="sm"
                onClick={() => setActiveTab && setActiveTab('credits')}
                className="mt-1 !px-0 !h-auto text-[11px]"
              >
                <span>Đối chiếu Sổ Công Nợ</span>
                <i className="ph ph-arrow-right text-xs"></i>
              </Button>
            </div>
          </div>

          {/* Sub-Tab Navigation & Filter Bar */}
          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-lg)] p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setSubTab('NOZZLE_SHIFTS')}
                className={`px-3 h-8 rounded-[var(--radius-sm)] text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                  subTab === 'NOZZLE_SHIFTS'
                    ? 'bg-[var(--teal)] text-white'
                    : 'bg-[var(--surface-muted)] text-[var(--ink-2)] hover:text-[var(--ink)] border border-[var(--line)]'
                }`}
              >
                <i className="ph ph-gauge"></i>
                <span>1. Bảng chốt đồng hồ vòi bơm (Trụ 1 - 6)</span>
              </button>
              <button
                type="button"
                onClick={() => setSubTab('CASH_LEDGER_M16')}
                className={`px-3 h-8 rounded-[var(--radius-sm)] text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                  subTab === 'CASH_LEDGER_M16'
                    ? 'bg-[var(--teal)] text-white'
                    : 'bg-[var(--surface-muted)] text-[var(--ink-2)] hover:text-[var(--ink)] border border-[var(--line)]'
                }`}
              >
                <i className="ph ph-book-open-text"></i>
                <span>2. Sổ quỹ tiền mặt lũy kế (Mẫu M16)</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-[var(--ink-2)] mr-1">Trạm xăng:</span>
              {userProfile?.role_code === 'STATION_MGR' ? (
                <Badge tone="teal" variant="outline">
                  <i className="ph ph-lock"></i>
                  <span>Trạm phụ trách:</span>
                  <span className="erp-mono font-semibold">
                    {userProfile.station_code || userProfile.assigned_station_id || 'HSP-CH01'}
                  </span>
                </Badge>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setStationFilter('ALL')}
                    className={`px-2.5 h-7 rounded-[var(--radius-sm)] text-xs font-medium transition-colors cursor-pointer ${
                      stationFilter === 'ALL'
                        ? 'bg-[var(--teal)] text-white'
                        : 'bg-[var(--surface)] border border-[var(--line)] text-[var(--ink-2)] hover:bg-[var(--surface-muted)]'
                    }`}
                  >
                    Tất cả ({stations.length} trạm)
                  </button>
                  {stations.map((st) => (
                    <button
                      type="button"
                      key={st.id}
                      onClick={() => setStationFilter(st.id)}
                      className={`px-2.5 h-7 rounded-[var(--radius-sm)] text-xs font-medium transition-colors cursor-pointer erp-mono ${
                        sameStationId(stationFilter, st.id) ||
                        stationFilter === st.station_code ||
                        stationFilter === st.code
                          ? 'bg-[var(--teal)] text-white'
                          : 'bg-[var(--surface)] border border-[var(--line)] text-[var(--ink-2)] hover:bg-[var(--surface-muted)]'
                      }`}
                    >
                      {st.station_code || st.code}
                    </button>
                  ))}
                </>
              )}
            </div>
          </div>

          {/* SUB-TAB 1: BẢNG CHỐT ĐỒNG HỒ VÒI BƠM */}
          {subTab === 'NOZZLE_SHIFTS' && (
            <div className="space-y-4">
              {filteredShifts.length === 0 ? (
                <DataTableShell>
                  <EmptyState
                    icon="ph-gas-pump"
                    title="Chưa có dữ liệu chốt ca phù hợp"
                    description="Thay đổi bộ lọc trạm hoặc nhấn Lập ca trực để ghi nhận số đồng hồ vòi bơm mới."
                  />
                </DataTableShell>
              ) : (
                filteredShifts.map((shift) => {
                  const totalCommercialLiters = (shift.nozzle_readings || [])
                    .filter((n) => !n.is_internal)
                    .reduce((s, n) => s + Number(n.sold_liters || 0), 0);
                  const totalInternalLiters = (shift.nozzle_readings || [])
                    .filter((n) => n.is_internal)
                    .reduce((s, n) => s + Number(n.sold_liters || 0), 0);

                  return (
                    <DataTableShell key={shift.id}>
                      {/* Shift Card Header */}
                      <div className="px-4 py-3 bg-[var(--surface-muted)] border-b border-[var(--line)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone="teal" variant="outline" className="erp-mono">
                              {shift.station_code}
                            </Badge>
                            <span className="text-[13px] font-semibold text-[var(--ink)]">{shift.station_name}</span>
                            {shift.voucher_id ? (
                              <DocStatusBadge status="POSTED" />
                            ) : (
                              <Badge tone="teal" variant="soft">
                                <i className="ph ph-check-circle"></i>
                                <span>Đã ghi nhận (Vận hành M16)</span>
                              </Badge>
                            )}
                            {isPeriodLocked && isPeriodLocked(shift.shift_date) && (
                              <Badge tone="neutral" variant="outline">
                                <i className="ph ph-lock"></i>
                                <span>Đã khóa sổ kỳ</span>
                              </Badge>
                            )}
                            {shift.is_price_change_shift && (
                              <Badge tone="fuel" variant="soft">
                                <i className="ph ph-lightning"></i>
                                <span>Ca cắt đổi giá 15h00</span>
                              </Badge>
                            )}
                          </div>
                          <p className="text-xs text-[var(--ink-2)] mt-1">
                            {shift.shift_time_label || `Ngày chốt: ${shift.shift_date}`} • Người bán hàng:{' '}
                            <span className="font-medium text-[var(--ink)]">{shift.seller_name || shift.manager_name}</span>
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {/* Trạng thái Nộp Tiền Về Công Ty (tách bạch CONFIRMED vs PENDING_CONFIRM khi có nhiều đợt nộp) */}
                          {(() => {
                            const shiftDeps = (Array.isArray(cashDeposits) ? cashDeposits : []).filter(
                              (cd) => cd && String(cd.shift_log_id || cd.shift_id) === String(shift.id)
                            );
                            const pendingDeps = shiftDeps.filter((cd) => cd.status === 'PENDING_CONFIRM');
                            const confirmedDeps = shiftDeps.filter((cd) => cd.status === 'CONFIRMED');
                            const confirmedTotal = confirmedDeps.length > 0
                              ? confirmedDeps.reduce((s, d) => s + Number(d.confirmed_amount ?? d.amount ?? 0), 0)
                              : (shift.bank_deposit_status === 'CONFIRMED' ? Number(shift.bank_deposited || 0) : 0);
                            const pendingTotal = pendingDeps.length > 0
                              ? pendingDeps.reduce((s, d) => s + Number(d.amount || 0), 0)
                              : (shift.bank_deposit_status === 'PENDING_CONFIRM' ? Number(shift.bank_deposited || 0) : 0);
                            const firstPendingDep = pendingDeps[0] || null;

                            return (
                              <>
                                {confirmedTotal > 0 && (
                                  <Badge tone="ok" variant="soft">
                                    <i className="ph ph-check"></i>
                                    <span>
                                      Đã xác nhận: {formatVND(confirmedTotal)} ₫
                                      {shift.target_bank_account ? ` (${shift.target_bank_account})` : ''}
                                    </span>
                                  </Badge>
                                )}
                                {(pendingTotal > 0 || shift.bank_deposit_status === 'PENDING_CONFIRM') && (
                                  <>
                                    <Badge tone="fuel" variant="soft">
                                      <i className="ph ph-clock"></i>
                                      <span>
                                        Chờ xác nhận{pendingTotal > 0 ? `: ${formatVND(pendingTotal)} ₫` : ''}
                                        {pendingDeps.length > 1 ? ` (${pendingDeps.length} đợt)` : ''}
                                      </span>
                                    </Badge>
                                    {['ACCOUNTANT', 'DIRECTOR'].includes(userProfile?.role_code) && (
                                      <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => {
                                          setConfirmingShift(shift);
                                          setConfirmingDeposit(firstPendingDep);
                                          setConfirmedDepositAmount(firstPendingDep?.amount || shift.bank_deposited || '');
                                          setDepositDestination(firstPendingDep?.destination_type || 'BANK');
                                          setTargetBank(firstPendingDep?.target_account_code || '1121.VCB');
                                        }}
                                        className="!border-[var(--teal)] !text-[var(--teal)]"
                                      >
                                        <i className="ph ph-check-circle"></i>
                                        <span>Xác nhận tiền vào TK</span>
                                      </Button>
                                    )}
                                  </>
                                )}
                              </>
                            );
                          })()}

                          {(shift.deposit_receipt_path || shift.deposit_receipt_img) && (
                            <PrivateAttachmentPreview
                              storagePath={shift.deposit_receipt_path || shift.deposit_receipt_img}
                              label="Biên lai NH"
                              compact
                            />
                          )}

                          {(shift.mech_meter_photo_path || shift.mech_meter_img) && (
                            <PrivateAttachmentPreview
                              storagePath={shift.mech_meter_photo_path || shift.mech_meter_img}
                              label="Đồng hồ cơ"
                              compact
                            />
                          )}

                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => setExecutivePrintShift(shift)}
                            className="!border-teal-300 !bg-teal-50/70 !text-teal-800 hover:!bg-teal-100"
                          >
                            <i className="ph ph-printer"></i>
                            <span>In Báo cáo A4 / Ảnh Zalo</span>
                          </Button>

                          {['ACCOUNTANT', 'DIRECTOR'].includes(userProfile?.role_code) && !shift.voucher_id && (
                            <>
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => handleOpenEditShift(shift)}
                                title="Sửa lại số liệu ca chốt M16 nhập sai (tự điều chỉnh tồn bồn)"
                              >
                                <i className="ph ph-pencil-simple"></i>
                                <span>Sửa ca</span>
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                disabled={deletingShiftId === shift.id}
                                onClick={() => handleDeleteShift(shift)}
                                title="Xóa ca chốt M16 nhập sai và hoàn trả tồn bồn"
                                className="!border-rose-200 !text-rose-700 hover:!bg-rose-50"
                              >
                                <i className="ph ph-trash"></i>
                                <span>{deletingShiftId === shift.id ? 'Đang xóa...' : 'Xóa ca'}</span>
                              </Button>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Bảng Đồng Hồ Cơ & Điện Tử Các Vòi Bơm */}
                      {shift.nozzle_readings && shift.nozzle_readings.length > 0 && (
                        <div className="overflow-x-auto">
                          <table className="erp-table w-full text-left border-collapse">
                            <thead>
                              <tr>
                                <th className="px-3 py-2">Trụ / Vòi</th>
                                <th className="px-3 py-2">Loại hàng</th>
                                <th className="px-3 py-2 text-right">Số cơ (Đầu → Cuối)</th>
                                <th className="px-3 py-2 text-right">Lít cơ</th>
                                <th className="px-3 py-2 text-right">Số điện tử (Đầu → Cuối)</th>
                                <th className="px-3 py-2 text-right">Xả gió</th>
                                <th className="px-3 py-2 text-right">Lượng bán ĐT (Lít)</th>
                                <th className="px-3 py-2 text-right">Đơn giá</th>
                                <th className="px-3 py-2 text-right">Thành tiền</th>
                                <th className="px-3 py-2 text-right">Lệch Cơ/ĐT</th>
                              </tr>
                            </thead>
                            <tbody>
                              {shift.nozzle_readings.map((nz, i) => (
                                <tr
                                  key={i}
                                  className={nz.is_internal ? 'bg-[var(--fuel-soft)]/50' : ''}
                                >
                                  <td className="px-3 py-2 whitespace-nowrap font-medium text-[var(--ink)] erp-mono">
                                    T{nz.pump_no} - V{nz.nozzle_no}
                                  </td>
                                  <td className="px-3 py-2">
                                    <span className="font-medium text-[var(--ink)]">{nz.fuel_label}</span>
                                    {nz.is_internal && (
                                      <Badge tone="fuel" variant="soft" className="ml-1.5">
                                        Cấp phát nội bộ
                                      </Badge>
                                    )}
                                  </td>
                                  <td className="px-3 py-2 whitespace-nowrap text-right erp-mono tabular-nums text-[var(--ink-2)]">
                                    {nz.mech_open} → <span className="font-semibold text-[var(--ink)]">{nz.mech_close}</span>
                                  </td>
                                  <td className="px-3 py-2 whitespace-nowrap text-right font-medium text-[var(--ink)] tabular-nums">
                                    {Number(nz.mech_close) - Number(nz.mech_open)} L
                                  </td>
                                  <td className="px-3 py-2 whitespace-nowrap text-right erp-mono tabular-nums text-[var(--ink-2)]">
                                    {formatDecimal(nz.elec_open)} →{' '}
                                    <span className="font-semibold text-[var(--ink)]">{formatDecimal(nz.elec_close)}</span>
                                  </td>
                                  <td className="px-3 py-2 whitespace-nowrap text-right text-[var(--mute)] tabular-nums">
                                    {nz.venting_liters > 0 ? `${nz.venting_liters} L` : '-'}
                                  </td>
                                  <td className="px-3 py-2 whitespace-nowrap text-right font-semibold text-[var(--teal)] tabular-nums">
                                    {formatDecimal(nz.sold_liters)} L
                                  </td>
                                  <td className="px-3 py-2 whitespace-nowrap text-right text-[var(--ink-2)] tabular-nums">
                                    {nz.is_internal ? 'Cấp phát' : `${formatVND(nz.unit_price)} ₫`}
                                  </td>
                                  <td className="px-3 py-2 whitespace-nowrap text-right font-semibold text-[var(--ink)] tabular-nums">
                                    {nz.is_internal ? '0 ₫' : `${formatVND(nz.amount)} ₫`}
                                  </td>
                                  <td
                                    className={`px-3 py-2 whitespace-nowrap text-right erp-mono tabular-nums font-medium ${
                                      Math.abs(Number(nz.diff_mech_elec || 0)) > 2
                                        ? 'text-[var(--flame)]'
                                        : 'text-[var(--mute)]'
                                    }`}
                                  >
                                    {Number(nz.diff_mech_elec || 0) > 0 ? '+' : ''}
                                    {formatDecimal(nz.diff_mech_elec)} L
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {/* Dòng tổng kết tiền hàng & công nợ trong ca */}
                      <div className="px-4 py-3 bg-[var(--surface-muted)] border-t border-[var(--line)] grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
                        <div>
                          <span className="text-[11px] text-[var(--ink-2)] block">Tổng lít thương mại</span>
                          <span className="font-semibold text-[var(--ink)] tabular-nums">
                            {formatDecimal(totalCommercialLiters)} Lít
                          </span>
                          {totalInternalLiters > 0 && (
                            <span className="text-[11px] text-[var(--fuel)] block tabular-nums">
                              + Cấp phát: {formatDecimal(totalInternalLiters)} L
                            </span>
                          )}
                        </div>
                        <div>
                          <span className="text-[11px] text-[var(--ink-2)] block">Tiền xăng dầu + nhớt</span>
                          <span className="font-semibold text-[var(--ink)] tabular-nums">{formatVND(shift.egas_revenue)} ₫</span>
                          {shift.lube_revenue > 0 && (
                            <span className="text-[11px] text-[var(--mute)] block tabular-nums">
                              (Nhớt: {formatVND(shift.lube_revenue)} ₫)
                            </span>
                          )}
                        </div>
                        <div>
                          <span className="text-[11px] text-[var(--ink-2)] block">Trừ công nợ ký sổ</span>
                          <span className="font-semibold text-[var(--ink)] tabular-nums">
                            -{formatVND(shift.credit_sales_amount)} ₫
                          </span>
                        </div>
                        <div>
                          <span className="text-[11px] text-[var(--ink-2)] block">Khách CK về công ty</span>
                          <span className="font-semibold text-[var(--teal)] tabular-nums">
                            -{formatVND(shift.customer_bank_transfer || 0)} ₫
                          </span>
                        </div>
                        <div>
                          <span className="text-[11px] text-[var(--ink-2)] block">Đã nộp về công ty</span>
                          <span className="font-semibold text-[var(--ok)] tabular-nums">
                            {formatVND(shift.bank_deposited)} ₫
                          </span>
                        </div>
                        <div>
                          <span className="text-[11px] text-[var(--ink-2)] block">Tiền còn giữ tại trạm</span>
                          <span className="font-semibold text-[var(--fuel)] text-[13px] tabular-nums">
                            {formatVND(shift.cash_handed_over)} ₫
                          </span>
                        </div>
                      </div>
                    </DataTableShell>
                  );
                })
              )}

              {isSupabaseMode() && typeof loadMoreShifts === 'function' && filteredShifts.length > 0 && (
                <div className="flex justify-center pt-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={loadingMoreShifts}
                    onClick={async () => {
                      setLoadingMoreShifts(true);
                      try {
                        await loadMoreShifts();
                      } finally {
                        setLoadingMoreShifts(false);
                      }
                    }}
                  >
                    <i className={`ph ${loadingMoreShifts ? 'ph-spinner animate-spin' : 'ph-clock-counter-clockwise'}`}></i>
                    <span>{loadingMoreShifts ? 'Đang tải thêm ca cũ...' : 'Tải thêm ca cũ hơn'}</span>
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* SUB-TAB 2: SỔ QUỸ TIỀN MẶT LŨY KẾ (MẪU M16) */}
          {subTab === 'CASH_LEDGER_M16' && (
            <DataTableShell
              title="Sổ quỹ kiêm báo cáo quỹ tiền mặt tại trạm (Chuẩn Mẫu M16)"
              right={<Badge tone="teal" variant="outline">Mẫu số: M16-Xăng Dầu</Badge>}
            >
              <div className="overflow-x-auto">
                <table className="erp-table w-full text-left border-collapse">
                  <thead>
                    <tr>
                      <th className="px-3 py-2">Ngày / Trạm</th>
                      <th className="px-3 py-2 text-right">Tồn quỹ đầu ca</th>
                      <th className="px-3 py-2 text-right">Tổng tiền bán hàng</th>
                      <th className="px-3 py-2 text-right">Trừ công nợ</th>
                      <th className="px-3 py-2 text-right">Khách CK về Cty</th>
                      <th className="px-3 py-2 text-right">Chi tại trạm</th>
                      <th className="px-3 py-2 text-right">Thu nợ tại trạm</th>
                      <th className="px-3 py-2 text-right">Đã nộp về Cty</th>
                      <th className="px-3 py-2 text-right">Còn giữ tại trạm</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredShifts.map((s) => (
                      <tr key={s.id}>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div className="font-medium text-[var(--ink)] erp-mono">
                            {s.shift_date} • {s.station_code}
                          </div>
                          <div className="text-xs text-[var(--mute)]">{s.seller_name || s.manager_name}</div>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-right text-[var(--ink-2)] tabular-nums">
                          {formatVND(s.opening_cash_balance || 0)} ₫
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-right font-semibold text-[var(--ink)] tabular-nums">
                          +{formatVND(s.egas_revenue)} ₫
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-right text-[var(--ink-2)] tabular-nums">
                          -{formatVND(s.credit_sales_amount)} ₫
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-right text-[var(--teal)] font-medium tabular-nums">
                          -{formatVND(s.customer_bank_transfer || 0)} ₫
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-right text-[var(--flame)] tabular-nums">
                          -{formatVND(Number(s.shift_expense_amount || 0) + Number(s.pump_calibration_amount || 0))} ₫
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-right text-[var(--ok)] font-medium tabular-nums">
                          +{formatVND(s.debt_collected_amount || 0)} ₫
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-right font-semibold text-[var(--ok)] tabular-nums">
                          -{formatVND(s.bank_deposited)} ₫
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-right font-semibold text-[var(--fuel)] bg-[var(--fuel-soft)]/50 tabular-nums">
                          {formatVND(s.cash_handed_over)} ₫
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </DataTableShell>
          )}
        </>
      )}

      {/* TAB 2: ĐỐI CHIẾU 3 CHIỀU EGAS & HĐĐT THEO NGÀY (TT99) */}
      {activeMainTab === 'reconciliation' && (
        <div className="space-y-4">
          {/* Thanh Bộ Lọc & Trạng Thái Đối Chiếu */}
          <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] p-4 border border-[var(--line)] space-y-3">
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1">
                  <label className="erp-label block text-[11px] font-medium text-[var(--ink-2)]">
                    Ngày đối chiếu
                  </label>
                  <input
                    type="date"
                    value={reconDate}
                    onChange={(e) => {
                      setReconDate(e.target.value);
                      setLocalEgasInvoices(null);
                    }}
                    className="erp-input w-40"
                  />
                </div>

                <div className="space-y-1">
                  <label className="erp-label block text-[11px] font-medium text-[var(--ink-2)]">
                    Cửa hàng / Trạm xăng
                  </label>
                  <select
                    value={reconStationId}
                    onChange={(e) => {
                      setReconStationId(e.target.value);
                      setLocalEgasInvoices(null);
                    }}
                    className="erp-input min-w-[220px]"
                  >
                    {stations.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.station_code} - {st.station_name || st.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="erp-label block text-[11px] font-medium text-[var(--ink-2)]">
                    Lọc chênh lệch
                  </label>
                  <select
                    value={reconStatusFilter}
                    onChange={(e) => setReconStatusFilter(e.target.value)}
                    className="erp-input min-w-[190px]"
                  >
                    <option value="ALL">Tất cả trạng thái</option>
                    <option value="MATCH">Khớp hoàn toàn (0 đ)</option>
                    <option value="ACCEPTABLE">Lệch trong định mức (&le; 20k)</option>
                    <option value="WARNING">Lệch vượt định mức (&gt; 20k)</option>
                  </select>
                </div>
              </div>

              {/* Trạng thái khóa chứng từ & Nút hành động */}
              <div className="flex flex-wrap items-center gap-2 pt-2 lg:pt-0 border-t lg:border-t-0 border-[var(--line)]">
                {hasPostedMInvoice && (
                  <Badge
                    tone="teal"
                    variant="soft"
                    title="Doanh thu ngày này đã được hạch toán vào Sổ cái qua phân hệ M-Invoice. Khi chốt đối chiếu hệ thống sẽ tự động bỏ qua Bút toán 1 (Doanh thu & Thuế) để chống trùng, chỉ hạch toán Tiền thực thu M16 và Xử lý lệch 131-KL."
                  >
                    <i className="ph ph-check-circle"></i>
                    <span>Đã đồng bộ doanh thu từ M-Invoice</span>
                  </Badge>
                )}
                {currentRecon?.doc_status === 'POSTED' ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="ok" variant="soft">
                      <i className="ph ph-lock-key"></i>
                      <span>Đã ghi sổ & khóa cứng (TT99)</span>
                    </Badge>
                    {['DIRECTOR', 'ACCOUNTANT'].includes(userProfile?.role_code) && (
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() =>
                          setUnlockingDoc({
                            collection: 'daily_reconciliations',
                            id: currentRecon.id,
                            code: currentRecon.journal_entry_id || currentRecon.id,
                            title: `Đối chiếu EGAS ngày ${reconDate} - ${selectedReconStation.name}`,
                            amount: varianceData.egasTotalAmount,
                          })
                        }
                        className="!border-[var(--fuel)]/40 !text-[var(--fuel)]"
                      >
                        <i className="ph ph-lock-open"></i>
                        <span>Mở khóa sửa</span>
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="neutral" variant="outline">
                      <i className="ph ph-pencil-simple"></i>
                      <span>Bản nháp (Đang đối chiếu)</span>
                    </Badge>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={handleSaveDraftReconciliation}
                    >
                      <i className="ph ph-floppy-disk"></i>
                      <span>Lưu bản nháp</span>
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      onClick={handlePostReconciliation}
                    >
                      <i className="ph ph-lightning"></i>
                      <span>Chốt đối chiếu & Sinh bút toán TT99</span>
                    </Button>
                  </div>
                )}
              </div>
            </div>

            {currentRecon?.doc_status === 'POSTED' && (
              <div className="p-3 bg-[var(--ok-soft)] rounded-[var(--radius-md)] border border-[var(--ok)]/25 text-xs text-[var(--ok)] flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <i className="ph ph-shield-check text-base shrink-0"></i>
                  <span>
                    Đã khóa ghi sổ bởi <span className="font-semibold">{currentRecon.lockedBy || 'Kế toán trưởng'}</span> lúc{' '}
                    <span className="font-semibold">{new Date(currentRecon.lockedAt || Date.now()).toLocaleString('vi-VN')}</span>
                  </span>
                </div>
                <div className="erp-mono font-semibold text-[11px]">
                  Số chứng từ kế toán: {currentRecon.journal_entry_id}
                </div>
              </div>
            )}
          </div>

          {/* Khối A: TỔNG HỢP CA M16 TRONG NGÀY */}
          <DataTableShell
            title={`Khối A: Tổng hợp ca trực M16 trong ngày (${selectedReconStation.station_code || selectedReconStation.code})`}
            right={
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {shiftsOfDay.length === 0 ? (
                  <span className="text-[var(--fuel)] font-medium">
                    Chưa có ca trực M16 nào ngày {reconDate}
                  </span>
                ) : (
                  shiftsOfDay.map((sh) => (
                    <Badge key={sh.id} tone="neutral" variant="outline">
                      <span>Ca {sh.id}: {sh.seller_name || sh.manager_name} ({formatVND(sh.egas_revenue)} ₫)</span>
                    </Badge>
                  ))
                )}
              </div>
            }
          >
            <div className="overflow-x-auto">
              <table className="erp-table w-full text-left border-collapse">
                <thead>
                  <tr>
                    <th className="px-3 py-2">Mặt hàng nhiên liệu</th>
                    <th className="px-3 py-2 text-right">Lít thực bán M16</th>
                    <th className="px-3 py-2 text-right">KĐ hoàn bồn</th>
                    <th className="px-3 py-2 text-right">Đơn giá niêm yết</th>
                    <th className="px-3 py-2 text-right">Thành tiền M16</th>
                  </tr>
                </thead>
                <tbody>
                  {m16Summary.fuels.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-[var(--mute)]">
                        Không có dữ liệu nhiên liệu trong ngày đã chọn.
                      </td>
                    </tr>
                  ) : (
                    m16Summary.fuels.map((f, idx) => (
                      <tr key={idx}>
                        <td className="px-3 py-2 font-medium text-[var(--ink)]">{f.fuel_name}</td>
                        <td className="px-3 py-2 text-right erp-mono font-semibold text-[var(--ink)] tabular-nums">
                          {formatDecimal(f.liters)} L
                        </td>
                        <td className="px-3 py-2 text-right erp-mono tabular-nums">
                          {f.calibration_return_liters > 0 ? (
                            <span className="text-[var(--teal)] font-semibold">
                              +{formatDecimal(f.calibration_return_liters)} L
                            </span>
                          ) : (
                            <span className="text-[var(--mute)]">0 L</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right erp-mono text-[var(--ink-2)] tabular-nums">
                          {formatVND(f.unit_price)} ₫/L
                        </td>
                        <td className="px-3 py-2 text-right erp-mono font-semibold text-[var(--teal)] tabular-nums">
                          {formatVND(f.amount)} ₫
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Các thẻ chỉ tiêu tài chính M16 */}
            <div className="p-4 bg-[var(--surface-muted)] border-t border-[var(--line)] grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div className="p-3 bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] space-y-1">
                <span className="text-[var(--ink-2)] block text-[11px] font-medium">Tổng lít xuất M16</span>
                <span className="erp-mono font-semibold text-[var(--ink)] text-sm tabular-nums">
                  {formatDecimal(m16Summary.total_liters)} L
                </span>
              </div>
              <div className="p-3 bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] space-y-1">
                <span className="text-[var(--ink-2)] block text-[11px] font-medium">Doanh thu M16</span>
                <span className="erp-mono font-semibold text-[var(--teal)] text-sm tabular-nums">
                  {formatVND(m16Summary.total_m16_revenue)} ₫
                </span>
              </div>
              <div className="p-3 bg-[var(--ok-soft)]/50 rounded-[var(--radius-md)] border border-[var(--ok)]/25 space-y-1">
                <span className="text-[var(--ok)] block text-[11px] font-medium">Tiền mặt nộp két (1111)</span>
                <span className="erp-mono font-semibold text-[var(--ink)] text-sm tabular-nums">
                  {formatVND(m16Summary.cash_collected)} ₫
                </span>
              </div>
              <div className="p-3 bg-[var(--teal-soft)]/50 rounded-[var(--radius-md)] border border-[var(--teal)]/25 space-y-1">
                <span className="text-[var(--teal)] block text-[11px] font-medium">Chuyển khoản QR (1121)</span>
                <span className="erp-mono font-semibold text-[var(--ink)] text-sm tabular-nums">
                  {formatVND(m16Summary.bank_transfer_amount)} ₫
                </span>
              </div>
              <div className="p-3 bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] space-y-1">
                <span className="text-[var(--ink-2)] block text-[11px] font-medium">Bán chịu B2B (131)</span>
                <span className="erp-mono font-semibold text-[var(--ink)] text-sm tabular-nums">
                  {formatVND(m16Summary.credit_b2b_amount)} ₫
                </span>
              </div>
            </div>
          </DataTableShell>

          {/* Khối B: DOANH THU HÓA ĐƠN ĐIỆN TỬ (EGAS / HĐĐT PHÁT HÀNH) */}
          <DataTableShell
            title="Khối B: Doanh thu Hóa đơn điện tử (EGAS / HĐĐT phát hành theo ngày)"
            right={
              <span className="text-[11px] text-[var(--ink-2)]">
                {currentRecon?.doc_status === 'POSTED'
                  ? 'Bản ghi đã chốt ghi sổ (Khóa chỉnh sửa)'
                  : 'Cho phép gõ trực tiếp trên bảng hoặc Import file Excel/CSV từ EGAS'}
              </span>
            }
          >
            <div className="overflow-x-auto">
              <table className="erp-table w-full text-left border-collapse">
                <thead>
                  <tr>
                    <th className="px-3 py-2">Mặt hàng</th>
                    <th className="px-3 py-2 text-center">Số HĐ</th>
                    <th className="px-3 py-2 text-right">Lít HĐĐT</th>
                    <th className="px-3 py-2 text-right">Tiền trước thuế</th>
                    <th className="px-3 py-2 text-right">Thuế GTGT</th>
                    <th className="px-3 py-2 text-right">Tổng tiền HĐĐT</th>
                    <th className="px-3 py-2 text-right bg-[var(--teal-soft)]/60 text-[var(--teal)]">Bán lẻ (131-KL)</th>
                    <th className="px-3 py-2 text-right bg-[var(--surface-muted)] text-[var(--ink)]">Bán buôn (131)</th>
                  </tr>
                </thead>
                <tbody>
                  {activeEgasInvoices.map((inv, idx) => (
                    <tr key={idx}>
                      <td className="px-3 py-2 font-medium text-[var(--ink)] whitespace-nowrap">
                        {inv.fuel_name}
                      </td>
                      <td className="px-3 py-2 text-center">
                        <input
                          type="number"
                          min="0"
                          disabled={currentRecon?.doc_status === 'POSTED'}
                          value={inv.invoice_count || ''}
                          onChange={(e) => handleUpdateEgasRow(inv.fuel_type, 'invoice_count', Number(e.target.value || 0))}
                          className="erp-input w-16 text-center erp-mono font-medium"
                        />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <input
                          type="number"
                          step="0.001"
                          min="0"
                          disabled={currentRecon?.doc_status === 'POSTED'}
                          value={inv.liters}
                          onChange={(e) => handleUpdateEgasRow(inv.fuel_type, 'liters', Number(e.target.value || 0))}
                          className="erp-input w-24 text-right erp-mono font-semibold"
                        />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <CurrencyInput
                          min={0}
                          disabled={currentRecon?.doc_status === 'POSTED'}
                          value={inv.pre_tax_amount}
                          onChange={(val) => handleUpdateEgasRow(inv.fuel_type, 'pre_tax_amount', val)}
                          className="w-28"
                        />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <CurrencyInput
                          min={0}
                          disabled={currentRecon?.doc_status === 'POSTED'}
                          value={inv.vat_amount}
                          onChange={(val) => handleUpdateEgasRow(inv.fuel_type, 'vat_amount', val)}
                          className="w-24"
                        />
                      </td>
                      <td className="px-3 py-2 text-right erp-mono font-semibold text-[var(--teal)] whitespace-nowrap tabular-nums">
                        {formatVND(inv.total_amount)} ₫
                      </td>
                      <td className="px-3 py-2 text-right bg-[var(--teal-soft)]/30">
                        <CurrencyInput
                          min={0}
                          disabled={currentRecon?.doc_status === 'POSTED'}
                          value={inv.retail_part}
                          onChange={(val) => handleUpdateEgasRow(inv.fuel_type, 'retail_part', val)}
                          className="w-28 text-[var(--teal)] font-semibold"
                        />
                      </td>
                      <td className="px-3 py-2 text-right bg-[var(--surface-muted)]/60">
                        <CurrencyInput
                          min={0}
                          disabled={currentRecon?.doc_status === 'POSTED'}
                          value={inv.b2b_part}
                          onChange={(val) => handleUpdateEgasRow(inv.fuel_type, 'b2b_part', val)}
                          className="w-24"
                        />
                      </td>
                    </tr>
                  ))}
                  <tr className="bg-[var(--surface-muted)] font-semibold border-t-2 border-[var(--line)] text-[var(--ink)]">
                    <td className="px-3 py-2.5">Tổng cộng HĐĐT</td>
                    <td className="px-3 py-2.5 text-center erp-mono tabular-nums">
                      {activeEgasInvoices.reduce((s, i) => s + Number(i.invoice_count || 0), 0)} HĐ
                    </td>
                    <td className="px-3 py-2.5 text-right erp-mono tabular-nums">
                      {formatDecimal(varianceData.egasTotalLiters)} L
                    </td>
                    <td className="px-3 py-2.5 text-right erp-mono tabular-nums">
                      {formatVND(varianceData.egasPreTax)} ₫
                    </td>
                    <td className="px-3 py-2.5 text-right erp-mono tabular-nums">
                      {formatVND(varianceData.egasVat)} ₫
                    </td>
                    <td className="px-3 py-2.5 text-right erp-mono text-[var(--teal)] tabular-nums">
                      {formatVND(varianceData.egasTotalAmount)} ₫
                    </td>
                    <td className="px-3 py-2.5 text-right erp-mono text-[var(--teal)] bg-[var(--teal-soft)]/50 tabular-nums">
                      {formatVND(varianceData.egasRetail)} ₫
                    </td>
                    <td className="px-3 py-2.5 text-right erp-mono text-[var(--ink)] bg-[var(--surface-muted)] tabular-nums">
                      {formatVND(varianceData.egasB2b)} ₫
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </DataTableShell>

          {/* Khối C: BẢNG ĐỐI CHIẾU 3 CHIỀU & PHÂN TÍCH CHÊNH LỆCH */}
          <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] p-4 border border-[var(--line)] space-y-3">
            <h3 className="text-[14px] font-semibold text-[var(--ink)] flex items-center gap-2">
              <i className="ph ph-scales text-[var(--teal)]"></i>
              <span>Khối C: Bảng đối chiếu 3 chiều & phân tích chênh lệch chuẩn TT99</span>
            </h3>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* So sánh Lít */}
              <div className="p-4 bg-[var(--surface-muted)] rounded-[var(--radius-md)] border border-[var(--line)] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-xs text-[var(--ink)]">
                    1. Kiểm tra sản lượng (Lít M16 vs Lít HĐĐT)
                  </span>
                  {varianceData.isLiterMatch ? (
                    <Badge tone="ok" variant="soft">Khớp 100%</Badge>
                  ) : varianceData.isLiterAcceptable ? (
                    <Badge tone="teal" variant="soft">
                      Lệch làm tròn &le; {varianceData.literTolerance} L (Hợp lệ)
                    </Badge>
                  ) : (
                    <Badge tone="fuel" variant="soft">
                      Cảnh báo lệch &gt; {varianceData.literTolerance} L
                    </Badge>
                  )}
                </div>

                <div className="space-y-1.5 text-xs text-[var(--ink-2)]">
                  <div className="flex justify-between py-1 border-b border-[var(--line)]">
                    <span>Tổng lít vòi bơm thực bán M16:</span>
                    <span className="erp-mono font-semibold text-[var(--ink)] tabular-nums">{formatDecimal(varianceData.m16Liters)} L</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-[var(--line)]">
                    <span>Tổng lít xuất Hóa đơn điện tử (EGAS):</span>
                    <span className="erp-mono font-semibold text-[var(--teal)] tabular-nums">{formatDecimal(varianceData.egasTotalLiters)} L</span>
                  </div>
                  <div className="flex justify-between py-1 font-semibold text-[var(--ink)]">
                    <span>Độ lệch lít (HĐĐT - M16):</span>
                    <span className={`erp-mono tabular-nums ${varianceData.diffLiters === 0 ? 'text-[var(--ok)]' : 'text-[var(--ink)]'}`}>
                      {varianceData.diffLiters > 0 ? `+${formatDecimal(varianceData.diffLiters)} L` : `${formatDecimal(varianceData.diffLiters)} L`}
                      <span className="text-[11px] font-normal text-[var(--mute)] ml-1">({varianceData.diffLitersPct}%)</span>
                    </span>
                  </div>
                </div>

                <p className="text-[11px] text-[var(--mute)] pt-1">
                  Dung sai cho phép: <span className="font-semibold text-[var(--ink-2)]">{varianceData.literTolerance} Lít</span>. Các sai lệch nhỏ do làm tròn số thập phân trên đồng hồ cơ điện tử và từng hóa đơn phát hành.
                </p>
              </div>

              {/* So sánh Tiền & Sai số làm tròn */}
              <div className="p-4 bg-[var(--surface-muted)] rounded-[var(--radius-md)] border border-[var(--line)] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-xs text-[var(--ink)]">
                    2. Kiểm tra dòng tiền & sai số làm tròn
                  </span>
                  {varianceData.isCashMatch ? (
                    <Badge tone="ok" variant="soft">Khớp 100% (0 ₫)</Badge>
                  ) : varianceData.cashDiff > 0 ? (
                    <Badge tone="ok" variant="soft">
                      Thừa tiền lẻ (+{formatVND(varianceData.cashDiff)} ₫) → TK 711
                    </Badge>
                  ) : varianceData.isCashAcceptable ? (
                    <Badge tone="fuel" variant="soft">
                      Thiếu định mức ({formatVND(varianceData.cashDiff)} ₫) → TK 811 B4
                    </Badge>
                  ) : (
                    <Badge tone="flame" variant="soft">
                      Thiếu vượt định mức ({formatVND(varianceData.cashDiff)} ₫) → TK 1381
                    </Badge>
                  )}
                </div>

                <div className="space-y-1.5 text-xs text-[var(--ink-2)]">
                  <div className="flex justify-between py-1 border-b border-[var(--line)]">
                    <span>Doanh thu HĐĐT bán lẻ (TK 131-KL):</span>
                    <span className="erp-mono font-semibold text-[var(--teal)] tabular-nums">{formatVND(varianceData.egasRetail)} ₫</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-[var(--line)]">
                    <span>Tiền mặt két trạm + QR thực thu (M16):</span>
                    <span className="erp-mono font-semibold text-[var(--ink)] tabular-nums">
                      {formatVND(varianceData.m16Cash + varianceData.m16Qr)} ₫
                    </span>
                  </div>
                  <div className="flex justify-between py-1 font-semibold">
                    <span className="text-[var(--ink)]">Chênh lệch tiền lẻ làm tròn:</span>
                    <span className={`erp-mono text-sm tabular-nums ${varianceData.cashDiff >= 0 ? 'text-[var(--ok)]' : 'text-[var(--fuel)]'}`}>
                      {varianceData.cashDiff > 0 ? `+${formatVND(varianceData.cashDiff)} ₫` : `${formatVND(varianceData.cashDiff)} ₫`}
                    </span>
                  </div>
                </div>

                <p className="text-[11px] text-[var(--mute)] pt-1">
                  Đánh giá hạch toán: <span className="font-semibold text-[var(--ink-2)]">{varianceData.statusLabel}</span>. Ngưỡng sai số làm tròn tối đa/ngày theo quy định: <span className="font-semibold text-[var(--ink-2)]">{formatVND(varianceData.maxCashDiff)} ₫</span>.
                </p>
              </div>
            </div>
          </div>

          {/* Khối D: BỘ BÚT TOÁN KẾ TOÁN THÔNG TƯ 99 (KHI ĐÃ POSTED) */}
          {currentRecon?.doc_status === 'POSTED' && (
            <DataTableShell
              title={`Khối D: Bộ bút toán kép đã ghi Sổ Kế Toán (${currentRecon.journal_entry_id})`}
              right={
                <Badge tone="ok" variant="soft">
                  Cân đối Nợ = Có: {formatVND(relatedJournalEntries.reduce((s, e) => s + Number(e.amount || 0), 0) / 2)} ₫
                </Badge>
              }
            >
              <div className="overflow-x-auto">
                <table className="erp-table w-full text-left border-collapse">
                  <thead>
                    <tr>
                      <th className="px-3 py-2">Ngày</th>
                      <th className="px-3 py-2">Số chứng từ</th>
                      <th className="px-3 py-2">Diễn giải nghiệp vụ</th>
                      <th className="px-3 py-2 text-center">Nợ</th>
                      <th className="px-3 py-2 text-center">Có</th>
                      <th className="px-3 py-2 text-right">Số tiền (VNĐ)</th>
                      <th className="px-3 py-2 text-center">Chỉ tiêu B4</th>
                      <th className="px-3 py-2 text-center">Trạng thái</th>
                    </tr>
                  </thead>
                  <tbody>
                    {relatedJournalEntries.map((je, idx) => (
                      <tr key={idx}>
                        <td className="px-3 py-2 erp-mono text-[var(--ink-2)]">{je.entry_date}</td>
                        <td className="px-3 py-2 erp-mono font-semibold text-[var(--teal)]">{je.voucher_no}</td>
                        <td className="px-3 py-2 text-[var(--ink)]">{je.description}</td>
                        <td className="px-3 py-2 text-center erp-mono font-semibold text-[var(--teal)] bg-[var(--teal-soft)]/35">
                          {je.debit_account}
                        </td>
                        <td className="px-3 py-2 text-center erp-mono font-semibold text-[var(--ok)] bg-[var(--ok-soft)]/35">
                          {je.credit_account}
                        </td>
                        <td className="px-3 py-2 text-right erp-mono font-semibold text-[var(--ink)] tabular-nums">
                          {formatVND(je.amount)} ₫
                        </td>
                        <td className="px-3 py-2 text-center">
                          {je.tax_non_deductible ? (
                            <Badge tone="fuel" variant="soft">
                              <i className="ph ph-shield-warning"></i>
                              <span>B4</span>
                            </Badge>
                          ) : (
                            <span className="text-[var(--mute)] erp-mono">-</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-center">
                          <DocStatusBadge status={je.doc_status || 'POSTED'} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="px-4 py-2.5 bg-[var(--surface-muted)] border-t border-[var(--line)] text-[11px] text-[var(--mute)]">
                Bút toán đối chiếu EGAS đã hạch toán xử lý dập tắt số dư TK 131-KL về đúng 0 VNĐ theo nguyên tắc Thông tư 99/2025/TT-BTC.
              </div>
            </DataTableShell>
          )}
        </div>
      )}

      {/* MODAL 1: LẬP BẢNG GIAO CA CHI TIẾT (CHỐT VÒI BƠM CƠ/ĐIỆN TỬ + BÁN NHỚT + CÔNG NỢ + SỔ QUỸ M16) */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-[#12232B]/40 z-50 flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
          <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] max-w-[97vw] xl:max-w-7xl w-full border border-[var(--line)] overflow-hidden my-4">
            <div className="px-5 py-4 bg-[var(--surface)] border-b border-[var(--line)] flex items-center justify-between gap-3">
              <div>
                <h3 className="text-[16px] font-semibold text-[var(--ink)]">
                  {editingShiftId
                    ? 'Sửa bảng giao ca M16 (Tự động điều chỉnh chênh lệch tồn bồn)'
                    : `Lập bảng giao ca chi tiết vòi bơm & quyết toán quỹ (Chốt ca ${activeStationSchedule.daily_cutoff_time})`}
                </h3>
                <p className="text-xs text-[var(--ink-2)] mt-0.5">
                  Số đầu ca được kế thừa từ số cuối ca trước. Sau khi bấm lưu, sản lượng xuất và công nợ sẽ đồng bộ sang Sổ Đo Bồn và Sổ Công Nợ.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="w-8 h-8 rounded-[var(--radius-sm)] text-[var(--ink-2)] hover:bg-[var(--surface-muted)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            <form
              onSubmit={handleCreateSubmit}
              className="p-5 space-y-5 text-sm max-h-[82vh] overflow-y-auto"
            >
              {chainSuccessBanner && (
                <div className="px-4 py-2.5 rounded-[var(--radius-md)] bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-semibold flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <i className="ph-fill ph-check-circle text-emerald-600 text-base shrink-0" />
                    <span>{chainSuccessBanner}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setChainSuccessBanner('')}
                    className="text-emerald-700 hover:opacity-75 cursor-pointer"
                  >
                    <i className="ph ph-x" />
                  </button>
                </div>
              )}

              {/* Thông tin chung của Ca */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 bg-[var(--surface-muted)] p-4 rounded-[var(--radius-md)] border border-[var(--line)]">
                <div>
                  <label className="erp-label block text-[11px] font-medium text-[var(--ink-2)] mb-1">Trạm xăng</label>
                  <select
                    value={userProfile.station_id || form.station_id}
                    disabled={Boolean(userProfile.station_id)}
                    onChange={(e) => {
                      const newStId = e.target.value;
                      const stObj = (stations || []).find((s) => sameStationId(s.id, newStId)) || null;
                      const sched = getStationShiftSchedule(stObj, systemConfig);
                      const prevSh = findPreviousShiftForStation(shiftLogs, newStId, form.shift_date, 'CA_NGAY');
                      setForm((prev) => ({
                        ...prev,
                        station_id: newStId,
                        shift_type: 'CA_NGAY',
                        is_price_change_shift: false,
                        seller_name: sched.default_manager_name || prev.seller_name,
                        opening_cash_balance: prevSh ? Number(prevSh.cash_handed_over || 0) : 0,
                      }));
                      setLubeRows(
                        sched.sells_lubricants
                          ? [
                              { id: 1, lube_name: 'Dầu nhớt Castrol Power 1 (Lon 1L)', quantity: 0, unit_price: 102540 },
                              { id: 2, lube_name: 'Nhớt N68 (Lít)', quantity: 0, unit_price: 56000 },
                            ]
                          : []
                      );
                      setNozzleRows(
                        buildShiftNozzlesForStation({
                          stationId: newStId,
                          pumpNozzles,
                          tanks: tankBaremTables,
                          shiftLogs,
                          shiftDate: form.shift_date || getTodayVN(),
                          shiftType: 'CA_NGAY',
                          shiftTimestamp: computeShiftPriceTimestamp(form.shift_date || getTodayVN(), 'CA_NGAY', sched.daily_cutoff_time),
                          getRetailPriceAt,
                          currentRetailPrices,
                          isSupabase: isSupabaseMode(),
                          localFallbackTemplate: DEFAULT_NOZZLE_TEMPLATE,
                        })
                      );
                    }}
                    className="erp-input w-full"
                  >
                    {stations.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.station_code} - {st.station_name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="erp-label block text-[11px] font-medium text-[var(--ink-2)] mb-1">Ngày chốt ca</label>
                  <input
                    type="date"
                    required
                    value={form.shift_date}
                    onChange={(e) => {
                      const nextDate = e.target.value;
                      setForm((prev) => ({ ...prev, shift_date: nextDate }));
                      refreshNozzlePricesOnly(
                        userProfile.station_id || form.station_id,
                        nextDate,
                        form.shift_type,
                        activeStationSchedule.daily_cutoff_time
                      );
                    }}
                    className="erp-input w-full"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="erp-label block text-[11px] font-medium text-[var(--ink-2)]">Loại ca trực</label>
                    {form.shift_type === 'CUTOVER_POST_15H' && (
                      <button
                        type="button"
                        onClick={handleApplyCutoverPost15h}
                        className="text-[11px] font-medium text-[var(--teal)] bg-[var(--teal-soft)] hover:opacity-85 px-2 py-0.5 rounded-[var(--radius-sm)] border border-[var(--teal)]/25 cursor-pointer"
                        title="Tự động nối chỉ số cuối ca trước 15h và nạp đơn giá mới"
                      >
                        Nối số & giá mới
                      </button>
                    )}
                  </div>
                  <select
                    value={form.shift_type}
                    onChange={(e) => {
                      const val = e.target.value;
                      setForm((prev) => ({
                        ...prev,
                        shift_type: val,
                        is_price_change_shift: val === 'CHOT_DOI_GIA_15H' || val === 'CUTOVER_PRE_15H' || val === 'CUTOVER_POST_15H',
                      }));
                      if (val === 'CUTOVER_POST_15H') {
                        setTimeout(() => handleApplyCutoverPost15h(), 30);
                      } else {
                        refreshNozzlePricesOnly(
                          userProfile.station_id || form.station_id,
                          form.shift_date,
                          val,
                          activeStationSchedule.daily_cutoff_time
                        );
                      }
                    }}
                    className="erp-input w-full"
                  >
                    <option value="CA_NGAY">
                      Chốt Ca Ngày ({activeStationSchedule.daily_cutoff_time} hằng ngày)
                    </option>
                    <option value="CUTOVER_PRE_15H">
                      Ca Cắt Trước {activeStationSchedule.thursday_price_cutover_time} T5 — Giá Cũ ({activeStationSchedule.daily_cutoff_time} → {activeStationSchedule.thursday_price_cutover_time})
                    </option>
                    <option value="CUTOVER_POST_15H">
                      Ca Sau {activeStationSchedule.thursday_price_cutover_time} T5 — Giá Mới (sau đổi giá)
                    </option>
                    <option value="NORMAL">Ca Thường (NORMAL)</option>
                    {(systemConfig?.workSchedule?.shifts || []).map((sh) => (
                      <option key={sh.id} value={sh.id}>
                        {sh.name} ({sh.start_time} - {sh.end_time})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="lg:col-span-2">
                  <label className="erp-label block text-[11px] font-medium text-[var(--ink-2)] mb-1">
                    Người bán hàng / Nhân viên trực ca *
                  </label>
                  <input
                    type="text"
                    required
                    value={form.seller_name}
                    onChange={(e) => setForm({ ...form, seller_name: e.target.value })}
                    placeholder="VD: Phan Văn Hoàng Vũ..."
                    className="erp-input w-full"
                  />
                </div>
              </div>

              {/* Thanh hỗ trợ chọn nhanh 3 nhịp ca ngày Thứ 5 đổi giá */}
              {isFormThursday && (
                <div className="px-4 py-2.5 rounded-[var(--radius-md)] bg-amber-50/80 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 text-amber-900 font-semibold">
                    <i className="ph-fill ph-clock-countdown text-amber-600 text-base" />
                    <span>
                      Ngày {form.shift_date} là Thứ 5 (Điều hành giá {activeStationSchedule.thursday_price_cutover_time}) — Chọn nhanh đúng ca:
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[
                      { id: 'CA_NGAY', label: `1. Ca ngày đến ${activeStationSchedule.daily_cutoff_time}` },
                      { id: 'CUTOVER_PRE_15H', label: `2. Ca cắt ${activeStationSchedule.daily_cutoff_time}→${activeStationSchedule.thursday_price_cutover_time} (Giá cũ)` },
                      { id: 'CUTOVER_POST_15H', label: `3. Ca sau ${activeStationSchedule.thursday_price_cutover_time} (Giá mới)` },
                    ].map((pill) => (
                      <button
                        key={pill.id}
                        type="button"
                        onClick={() => {
                          setForm((prev) => ({
                            ...prev,
                            shift_type: pill.id,
                            is_price_change_shift: pill.id !== 'CA_NGAY',
                          }));
                          if (pill.id === 'CUTOVER_POST_15H') {
                            setTimeout(() => handleApplyCutoverPost15h(), 30);
                          } else {
                            refreshNozzlePricesOnly(
                              userProfile.station_id || form.station_id,
                              form.shift_date,
                              pill.id,
                              activeStationSchedule.daily_cutoff_time
                            );
                          }
                        }}
                        className={`px-2.5 py-1 rounded-lg font-bold border transition-colors cursor-pointer ${
                          form.shift_type === pill.id
                            ? 'bg-teal-700 text-white border-teal-700'
                            : 'bg-white text-slate-700 border-amber-200 hover:bg-amber-100/60'
                        }`}
                      >
                        {pill.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* PHẦN 1: BẢNG CHỐT ĐỒNG HỒ CƠ & ĐIỆN TỬ TỪNG VÒI BƠM */}
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div>
                    <h4 className="text-[13px] font-semibold text-[var(--ink)]">
                      I. Bảng chốt chỉ số đồng hồ cơ & điện tử từng vòi bơm
                    </h4>
                    <p className="text-[11px] text-[var(--fuel)] mt-0.5">
                      Lưu ý nhập số: Gõ liền số nguyên/thập phân, không gõ dấu chấm ngăn hàng nghìn (VD: mười nghìn lít nhập <code>10000</code>, không nhập <code>10.000</code>).
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-[var(--ink-2)] tabular-nums">
                      Lít thương mại: <span className="font-semibold text-[var(--ink)]">{formatDecimal(liveShiftCalc.totalCommercialLiters)} L</span> •
                      Tiền xăng dầu: <span className="font-semibold text-[var(--teal)]">{formatVND(liveShiftCalc.fuelRevenue)} ₫</span>
                    </span>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => handleInheritFromPreviousShift()}
                      title="Tự động lấy chỉ số cuối của ca liền trước điền vào Cơ đầu & Điện tử đầu"
                    >
                      <i className="ph ph-link-simple"></i>
                      <span>Nối số từ ca trước</span>
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={handleAddNozzleRow}
                      title="Thêm vòi hoặc trụ bơm mới vào ca này"
                    >
                      <i className="ph ph-plus"></i>
                      <span>Thêm vòi/trụ</span>
                    </Button>
                  </div>
                </div>

                {(meterValidationIssues.errors.length > 0 || meterValidationIssues.warnings.length > 0) && (
                  <div className="mb-2 space-y-1.5 text-xs">
                    {meterValidationIssues.errors.map((err, i) => (
                      <div key={`me-${i}`} className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 font-semibold flex items-center gap-2">
                        <i className="ph-fill ph-x-circle text-rose-600 shrink-0" />
                        <span>{err} (Kiểm tra lại tránh gõ thiếu số!)</span>
                      </div>
                    ))}
                    {meterValidationIssues.warnings.map((warn, i) => (
                      <div key={`mw-${i}`} className="px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 font-medium flex items-center gap-2">
                        <i className="ph-fill ph-warning-circle text-amber-600 shrink-0" />
                        <span>{warn}</span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="border border-[var(--line)] rounded-[var(--radius-md)] overflow-x-auto">
                  <table className="erp-table w-full text-left border-collapse">
                    <thead>
                      <tr>
                        <th className="px-2.5 py-2 whitespace-nowrap">Trụ/Vòi</th>
                        <th className="px-2.5 py-2 whitespace-nowrap min-w-[165px]">Mặt hàng / Nhiên liệu</th>
                        <th className="px-2 py-2 text-right whitespace-nowrap">Cơ đầu</th>
                        <th className="px-2 py-2 text-right whitespace-nowrap">Cơ cuối *</th>
                        <th className="px-2 py-2 text-right whitespace-nowrap">ĐT đầu</th>
                        <th className="px-2 py-2 text-right whitespace-nowrap">ĐT cuối *</th>
                        <th className="px-2 py-2 text-right whitespace-nowrap">Xả gió</th>
                        <th className="px-2 py-2 text-right text-[var(--teal)] whitespace-nowrap">KĐ hoàn bồn</th>
                        <th className="px-2 py-2 text-left text-[var(--ink-2)] whitespace-nowrap">Ghi chú KĐ</th>
                        <th className="px-2.5 py-2 text-right whitespace-nowrap">Lít bán</th>
                        <th className="px-2 py-2 text-right whitespace-nowrap">Đơn giá</th>
                        <th className="px-2.5 py-2 text-right whitespace-nowrap">Thành tiền</th>
                        <th className="px-2 py-2 text-center w-8">Xóa</th>
                      </tr>
                    </thead>
                    <tbody>
                      {liveShiftCalc.computedNozzles.length === 0 && (
                        <tr>
                          <td colSpan={13} className="px-4 py-8 text-center">
                            <div className="flex flex-col items-center gap-2 text-xs text-slate-600">
                              <i className="ph ph-gas-pump text-2xl text-amber-500"></i>
                              <p className="font-bold text-slate-800">
                                Trạm này chưa khai báo trụ/vòi bơm trong Cơ sở dữ liệu
                              </p>
                              <p className="text-[11px] text-slate-500">
                                Hệ thống không tự sinh vòi bơm giả ở chế độ Production. Vui lòng vào Cài đặt để khai báo Trụ/Vòi bơm gắn với Bồn chứa.
                              </p>
                              {typeof setActiveTab === 'function' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setShowCreateModal(false);
                                    setActiveTab('settings');
                                  }}
                                  className="mt-1 px-3.5 py-1.5 bg-[var(--teal)] text-white rounded-md font-semibold cursor-pointer"
                                >
                                  Đi tới Cài đặt Trạm & Trụ bơm
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                      {liveShiftCalc.computedNozzles.map((row, idx) => (
                        <tr key={idx} className={row.is_internal ? 'bg-[var(--fuel-soft)]/50' : ''}>
                          <td className="px-2.5 py-2 font-medium text-[var(--ink)] erp-mono whitespace-nowrap">
                            T{row.pump_no} - V{row.nozzle_no}
                          </td>
                          <td className="px-2 py-2 space-y-1">
                            <select
                              value={row.fuel_type || 'E10_RON95_III'}
                              onChange={(e) => {
                                const ft = e.target.value;
                                const labels = {
                                  E10_RON95_III: 'Xăng E10 RON 95-III',
                                  RON95_III: 'Xăng RON 95-III',
                                  RON95_V: 'Xăng E10 RON 95-V',
                                  DO_005S: 'Dầu DO 0,05S-II',
                                  DO_0001S: 'Dầu DO 0,001S-V',
                                };
                                const newPrice = row.is_internal ? 0 : Number(getStationRetailPrice ? getStationRetailPrice(ft, form.station_id) : currentRetailPrices[ft] || row.unit_price);
                                setNozzleRows((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, fuel_type: ft, fuel_label: `${labels[ft] || ft} (Vòi ${item.nozzle_no})`, unit_price: newPrice } : item
                                  )
                                );
                              }}
                              className="w-full px-1.5 py-1 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-sm)] text-[11px] font-medium text-[var(--teal)]"
                            >
                              <option value="E10_RON95_III">Xăng E10 RON 95-III</option>
                              <option value="RON95_III">Xăng RON 95-III</option>
                              <option value="RON95_V">Xăng E10 RON 95-V</option>
                              <option value="DO_005S">Dầu DO 0,05S-II</option>
                              <option value="DO_0001S">Dầu DO 0,001S-V</option>
                            </select>
                            <input
                              type="text"
                              value={row.fuel_label || ''}
                              onChange={(e) => handleUpdateNozzleRow(idx, 'fuel_label', e.target.value)}
                              className="w-full px-1.5 py-0.5 border border-transparent hover:border-[var(--line)] focus:border-[var(--teal)] rounded-[var(--radius-sm)] text-[11px] text-[var(--ink-2)] focus:outline-none"
                              title="Nhấp để sửa tên hiển thị"
                            />
                          </td>
                          <td className="px-2 py-2 text-right">
                            <input
                              type="number"
                              inputMode="decimal"
                              value={row.mech_open}
                              onChange={(e) =>
                                handleUpdateNozzleRow(idx, 'mech_open', e.target.value)
                              }
                              className="erp-input w-20 text-right erp-mono"
                            />
                          </td>
                          <td className="px-2 py-2 text-right">
                            <input
                              type="number"
                              inputMode="decimal"
                              value={row.mech_close}
                              onChange={(e) =>
                                handleUpdateNozzleRow(idx, 'mech_close', e.target.value)
                              }
                              className="erp-input w-20 text-right erp-mono font-semibold !border-[var(--teal)]/40 bg-[var(--teal-soft)]/30"
                            />
                          </td>
                          <td className="px-2 py-2 text-right">
                            <input
                              type="number"
                              step="0.001"
                              inputMode="decimal"
                              value={row.elec_open}
                              onChange={(e) =>
                                handleUpdateNozzleRow(idx, 'elec_open', e.target.value)
                              }
                              className="erp-input w-24 text-right erp-mono"
                            />
                          </td>
                          <td className="px-2 py-2 text-right">
                            <input
                              type="number"
                              step="0.001"
                              inputMode="decimal"
                              value={row.elec_close}
                              onChange={(e) =>
                                handleUpdateNozzleRow(idx, 'elec_close', e.target.value)
                              }
                              className="erp-input w-24 text-right erp-mono font-semibold !border-[var(--teal)]/40 bg-[var(--teal-soft)]/30"
                            />
                          </td>
                          <td className="px-2 py-2 text-right">
                            <input
                              type="number"
                              step="0.1"
                              inputMode="decimal"
                              value={row.venting_liters}
                              onChange={(e) =>
                                handleUpdateNozzleRow(idx, 'venting_liters', e.target.value)
                              }
                              className="erp-input w-16 text-right erp-mono"
                            />
                          </td>
                          <td className="px-2 py-2 text-right">
                            <input
                              type="number"
                              step="0.1"
                              min="0"
                              inputMode="decimal"
                              placeholder="0"
                              value={row.calibration_return_liters || ''}
                              onChange={(e) =>
                                handleUpdateNozzleRow(idx, 'calibration_return_liters', e.target.value)
                              }
                              className="erp-input w-16 text-right erp-mono font-semibold !border-[var(--teal)]/35 bg-[var(--teal-soft)]/40 text-[var(--teal)]"
                              title="Bơm kiểm định đã đổ hoàn trả trực tiếp về bồn (không tính xuất bán)"
                            />
                          </td>
                          <td className="px-2 py-2">
                            <input
                              type="text"
                              placeholder="Bình 20L..."
                              value={row.calibration_note || ''}
                              onChange={(e) =>
                                handleUpdateNozzleRow(idx, 'calibration_note', e.target.value)
                              }
                              className="erp-input w-20 text-[11px]"
                              title="Ghi chú tem/bình kiểm định"
                            />
                          </td>
                          <td className="px-2.5 py-2 text-right font-semibold text-[var(--teal)] tabular-nums">
                            {formatDecimal(row.sold_liters)} L
                          </td>
                          <td className="px-2 py-2 text-right">
                            {row.is_internal ? (
                              <span className="text-[11px] font-medium text-[var(--fuel)]">
                                Cấp phát
                              </span>
                            ) : (
                              <CurrencyInput
                                value={row.unit_price}
                                onChange={(val) =>
                                  handleUpdateNozzleRow(idx, 'unit_price', val)
                                }
                                className="w-24"
                              />
                            )}
                          </td>
                          <td className="px-2.5 py-2 text-right font-semibold text-[var(--ink)] tabular-nums">
                            {formatVND(row.amount)} ₫
                          </td>
                          <td className="px-2 py-2 text-center">
                            {nozzleRows.length > 1 && (
                              <button
                                type="button"
                                onClick={() => setNozzleRows((prev) => prev.filter((_, i) => i !== idx))}
                                className="text-[var(--mute)] hover:text-[var(--flame)] p-1 cursor-pointer transition-colors"
                                title="Xóa vòi bơm này khỏi ca"
                              >
                                <i className="ph ph-trash"></i>
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* PHẦN 2: BÁN DẦU NHỚT PHỤ TRỢ & GHI NHẬN CÔNG NỢ KÝ SỔ TRONG CA */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Bán dầu nhớt */}
                <div className="border border-[var(--line)] rounded-[var(--radius-md)] p-4 space-y-3 bg-[var(--surface)]">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-[13px] font-semibold text-[var(--ink)]">
                      II. Bán dầu nhớt phụ trợ (Castrol, N50, N68...)
                    </h4>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-[var(--teal)] tabular-nums">
                        +{formatVND(liveShiftCalc.lubeRevenue)} ₫
                      </span>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => setLubeRows((prev) => [...prev, { id: Date.now(), lube_name: 'Dầu nhớt Castrol 1L', quantity: 0, unit_price: 102540 }])}
                      >
                        <i className="ph ph-plus"></i>
                        <span>Thêm nhớt</span>
                      </Button>
                    </div>
                  </div>

                  {lubeRows.map((lube, idx) => (
                    <div key={lube.id} className="grid grid-cols-12 gap-2 text-xs items-center">
                      <input
                        type="text"
                        value={lube.lube_name}
                        onChange={(e) =>
                          setLubeRows((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, lube_name: e.target.value } : item
                            )
                          )
                        }
                        placeholder="Tên dầu nhớt"
                        className="erp-input col-span-5"
                      />
                      <input
                        type="number"
                        step="0.25"
                        value={lube.quantity}
                        onChange={(e) =>
                          setLubeRows((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, quantity: e.target.value } : item
                            )
                          )
                        }
                        placeholder="SL"
                        title="Số lượng bán"
                        className="erp-input col-span-2 text-right erp-mono"
                      />
                      <CurrencyInput
                        value={lube.unit_price}
                        onChange={(val) =>
                          setLubeRows((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, unit_price: val } : item
                            )
                          )
                        }
                        placeholder="Đơn giá"
                        title="Đơn giá bán"
                        className="col-span-3"
                      />
                      <div className="col-span-2 text-right font-semibold text-[var(--ink)] tabular-nums">
                        {formatVND(Number(lube.quantity || 0) * Number(lube.unit_price || 0))} ₫
                      </div>
                    </div>
                  ))}
                </div>

                {/* Khách ký sổ công nợ trong ca */}
                <div className="border border-[var(--line)] rounded-[var(--radius-md)] p-4 space-y-3 bg-[var(--surface)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-[13px] font-semibold text-[var(--ink)]">
                        III. Khách hàng ký sổ công nợ trong ca (Đồng bộ Sổ Công Nợ)
                      </h4>
                      <span className="text-[11px] text-[var(--mute)]">
                        Kéo tự động phiếu nhân viên đã ghi tại quầy hoặc bấm ghi nhanh ngay tại đây
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold text-[var(--ink)] tabular-nums mr-1">
                        -{formatVND(liveShiftCalc.totalCreditInShift)} ₫
                      </span>
                      <button
                        type="button"
                        disabled={pullingB2bPickups}
                        onClick={handlePullB2bPickupsForShift}
                        className="px-2.5 py-1 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                        title="Tự động kéo toàn bộ phiếu lấy hàng B2B chưa chốt ca của trạm trong khung ngày ca trực"
                      >
                        <i className={`ph ${pullingB2bPickups ? 'ph-spinner animate-spin' : 'ph-download-simple'}`} />
                        <span>{pullingB2bPickups ? 'Đang kéo...' : 'Kéo công nợ B2B'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setQuickPickupAppendToM16(true);
                          setShowQuickPickupModal(true);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                        title="Ghi nhanh phiếu lấy hàng B2B lưu vào Sổ Công Nợ và tự thêm vào ca này"
                      >
                        <i className="ph ph-truck" />
                        <span>+ Ghi phiếu</span>
                      </button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => setCreditRows((prev) => [...prev, { customer_id: availableCreditCustomers[0]?.id || '', vehicle_plate: '', fuel_type: 'DO_005S', volume_liters: 0, amount: 0 }])}
                      >
                        <i className="ph ph-plus"></i>
                        <span>Dòng tay</span>
                      </Button>
                    </div>
                  </div>

                  {pulledB2bNotice && (
                    <div
                      className={`px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-between gap-2 ${
                        pulledB2bNotice.startsWith('error:')
                          ? 'bg-rose-50 border border-rose-200 text-rose-700'
                          : pulledB2bNotice.startsWith('✓')
                            ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                            : 'bg-amber-50 border border-amber-200 text-amber-800'
                      }`}
                    >
                      <span>{pulledB2bNotice.replace(/^error:/, '')}</span>
                      <button
                        type="button"
                        onClick={() => setPulledB2bNotice('')}
                        className="opacity-70 hover:opacity-100 cursor-pointer"
                      >
                        <i className="ph ph-x" />
                      </button>
                    </div>
                  )}

                  {creditRows.map((cr, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2 text-xs items-center">
                      <div className="col-span-5">
                        <SearchableSelect
                          size="xs"
                          allowEmpty
                          value={String(cr.customer_id || '')}
                          placeholder="-- Chọn khách B2B --"
                          emptyLabel="-- Chưa chọn khách --"
                          searchPlaceholder="Gõ: Con Ong, Á Châu, Danh Ngọc..."
                          dropdownMinWidth={300}
                          options={creditCustomerSelectOptions}
                          onChange={(val) =>
                            setCreditRows((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, customer_id: val } : item
                              )
                            )
                          }
                        />
                      </div>
                      <input
                        type="text"
                        value={cr.vehicle_plate}
                        onChange={(e) =>
                          setCreditRows((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, vehicle_plate: e.target.value } : item
                            )
                          )
                        }
                        placeholder="Biển số xe / Ghi chú"
                        className="erp-input erp-mono col-span-3"
                      />
                      <div className="col-span-3">
                        <CurrencyInput
                          value={cr.amount}
                          onChange={(val) =>
                            setCreditRows((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, amount: val } : item
                              )
                            )
                          }
                          placeholder="Thành tiền"
                        />
                      </div>
                      <div className="col-span-1 text-center">
                        {creditRows.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setCreditRows((prev) => prev.filter((_, i) => i !== idx))}
                            className="text-slate-400 hover:text-rose-600 p-1 cursor-pointer"
                            title="Xóa dòng công nợ này"
                          >
                            <i className="ph ph-trash" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* PHẦN IV: QUYẾT TOÁN SỔ QUỸ TIỀN MẶT & 4 KÊNH THỰC THU M16 */}
              <div className="bg-[var(--surface-muted)] p-4 rounded-[var(--radius-md)] border border-[var(--line)] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-[13px] font-semibold text-[var(--ink)] flex items-center gap-1.5">
                    <i className="ph ph-coins text-[var(--teal)]"></i>
                    <span>IV. 4 Kênh thực thu & quyết toán sổ quỹ két trạm (Mẫu M16)</span>
                  </h4>
                  <span className="text-xs text-[var(--ink-2)]">
                    Doanh thu vòi bơm: <span className="font-semibold text-[var(--ink)] tabular-nums">{formatVND(liveShiftCalc.totalGrossRevenue)} ₫</span>
                  </span>
                </div>

                {/* 4 KÊNH THỰC THU DOANH THU CA */}
                <div className="p-3 bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] space-y-3">
                  <div className="text-xs font-medium text-[var(--ink)] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>Phân loại 4 kênh thực thu doanh thu</span>
                      <span className="text-[11px] text-[var(--mute)] font-normal">(Đối chiếu tổng dòng tiền với doanh thu vòi)</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const nonCash =
                          Number(form.qr_transfer_collected || form.customer_bank_transfer || 0) +
                          Number(form.pos_card_collected || 0) +
                          Number(form.b2b_credit_sales !== '' ? form.b2b_credit_sales : liveShiftCalc.totalCreditInShift || 0);
                        const remainCash = Math.max(0, Math.round(liveShiftCalc.totalGrossRevenue - nonCash));
                        setForm((prev) => ({ ...prev, cash_collected: remainCash, discrepancy_reason: '' }));
                      }}
                      className="px-2.5 py-1 rounded-lg bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 text-[11px] font-bold cursor-pointer"
                      title="Tự động điền Tiền mặt = Doanh thu vòi - QR - POS - B2B để khớp 0 đ"
                    >
                      Điền khớp doanh thu
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                    <div>
                      <label className="erp-label block text-[11px] text-[var(--ink-2)] mb-1 font-medium">
                        Kênh 1: Tiền mặt thu tại vòi (1111)
                      </label>
                      <CurrencyInput
                        value={form.cash_collected !== undefined && form.cash_collected !== '' ? form.cash_collected : liveShiftCalc.cashCollected}
                        onChange={(val) => setForm({ ...form, cash_collected: val })}
                        placeholder="Tiền mặt thu thực tế"
                      />
                      <span className="text-[11px] text-[var(--mute)] mt-1 block">Nhập quỹ két trạm TK 1111-CH</span>
                    </div>

                    <div>
                      <label className="erp-label block text-[11px] text-[var(--teal)] mb-1 font-medium">
                        Kênh 2: CK thẳng QR tại vòi (1121)
                      </label>
                      <CurrencyInput
                        value={form.qr_transfer_collected !== undefined && form.qr_transfer_collected !== '' ? form.qr_transfer_collected : (form.customer_bank_transfer || 0)}
                        onChange={(val) =>
                          setForm({
                            ...form,
                            qr_transfer_collected: val,
                            customer_bank_transfer: val,
                          })
                        }
                        placeholder="0"
                      />
                      <span className="text-[11px] text-[var(--teal)] mt-1 block">Tiền vào tài khoản Cty TK 1121</span>
                    </div>

                    <div>
                      <label className="erp-label block text-[11px] text-[var(--ok)] mb-1 font-medium">
                        Kênh 3: Quẹt thẻ POS tại trạm (131-POS)
                      </label>
                      <CurrencyInput
                        value={form.pos_card_collected || 0}
                        onChange={(val) => setForm({ ...form, pos_card_collected: val })}
                        placeholder="0"
                      />
                      <span className="text-[11px] text-[var(--ok)] mt-1 block">Chờ quyết toán POS TK 131-POS</span>
                    </div>

                    <div>
                      <label className="erp-label block text-[11px] text-[var(--ink-2)] mb-1 font-medium">
                        Kênh 4: B2B ký nợ công nợ (131)
                      </label>
                      <CurrencyInput
                        value={form.b2b_credit_sales !== undefined && form.b2b_credit_sales !== '' ? form.b2b_credit_sales : liveShiftCalc.totalCreditInShift}
                        onChange={(val) => setForm({ ...form, b2b_credit_sales: val })}
                        placeholder="0"
                      />
                      <span className="text-[11px] text-[var(--mute)] mt-1 block">Tự động lấy từ danh sách ký nợ</span>
                    </div>
                  </div>

                  {/* THANH CÂN ĐỐI DÒNG TIỀN REAL-TIME */}
                  <div className={`p-3 rounded-[var(--radius-md)] border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${
                    liveShiftCalc.isMajorDiscrepancy
                      ? 'bg-[var(--flame-soft)] border-[var(--flame)]/30 text-[var(--flame)]'
                      : liveShiftCalc.absDiff > 0
                      ? 'bg-[var(--fuel-soft)] border-[var(--fuel)]/30 text-[var(--fuel)]'
                      : 'bg-[var(--ok-soft)] border-[var(--ok)]/30 text-[var(--ok)]'
                  }`}>
                    <div className="flex items-center gap-2">
                      <i className={`ph ${
                        liveShiftCalc.isMajorDiscrepancy
                          ? 'ph-warning-octagon text-base text-[var(--flame)]'
                          : liveShiftCalc.absDiff > 0
                          ? 'ph-info text-base text-[var(--fuel)]'
                          : 'ph-check-circle text-base text-[var(--ok)]'
                      }`}></i>
                      <div>
                        <div className="font-semibold">
                          Tổng 4 kênh: <span className="underline erp-mono tabular-nums">{formatVND(liveShiftCalc.total4Channels)} ₫</span>
                          {' '}•{' '}
                          Doanh thu vòi: <span className="erp-mono tabular-nums">{formatVND(liveShiftCalc.totalGrossRevenue)} ₫</span>
                          {' '}•{' '}
                          Chênh lệch: <span className={`erp-mono font-semibold tabular-nums ${liveShiftCalc.isMajorDiscrepancy ? 'text-[var(--flame)]' : ''}`}>
                            {liveShiftCalc.balanceDiff > 0 ? '+' : ''}{formatVND(liveShiftCalc.balanceDiff)} ₫
                          </span>
                        </div>
                        <div className="text-[11px] mt-0.5">
                          {liveShiftCalc.isExactMatch ? (
                            <span className="text-[var(--ok)] font-medium">Khớp tuyệt đối 100% (0 ₫)</span>
                          ) : liveShiftCalc.isBalancedWithTolerance ? (
                            <span className="text-[var(--ok)] font-medium">
                              Khớp (Lệch làm tròn {liveShiftCalc.balanceDiff > 0 ? '+' : ''}{formatVND(liveShiftCalc.balanceDiff)} ₫ &le; {formatVND(liveShiftCalc.shiftRoundingTolerance)} ₫) — Cho phép chốt ca
                            </span>
                          ) : (
                            <span className="text-[var(--flame)] font-medium">Chênh lệch vượt mức dung sai {formatVND(liveShiftCalc.shiftRoundingTolerance)} ₫. Vui lòng kiểm tra lại hoặc nhập giải trình trước khi lưu ca.</span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* GIẢI TRÌNH LỆCH DÒNG TIỀN */}
                  {liveShiftCalc.isMajorDiscrepancy && (
                    <div className="p-3 bg-[var(--flame-soft)] border border-[var(--flame)]/30 rounded-[var(--radius-md)] space-y-1.5">
                      <label className="block text-[var(--flame)] font-semibold text-xs">
                        Lý do giải trình chênh lệch dòng tiền ca (&gt; 10.000 ₫) *
                      </label>
                      <textarea
                        required
                        rows={2}
                        value={form.discrepancy_reason || ''}
                        onChange={(e) => setForm({ ...form, discrepancy_reason: e.target.value })}
                        placeholder="Giải trình cụ thể nguyên nhân: ví dụ khách CK nhầm số tiền, nhầm tiền thừa, sai số kiểm đếm tiền mặt..."
                        className="w-full px-3 py-1.5 border border-[var(--flame)]/40 rounded-[var(--radius-sm)] bg-[var(--surface)] text-xs text-[var(--ink)] focus:outline-none focus:border-[var(--flame)]"
                      />
                    </div>
                  )}
                </div>

                {/* SỔ QUỸ KÉT TRẠM & NỘP TIỀN NGÂN HÀNG */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div>
                    <label className="erp-label block text-[11px] text-[var(--ink-2)] mb-1">1. Tồn quỹ đầu ca (VNĐ)</label>
                    <CurrencyInput
                      value={form.opening_cash_balance}
                      onChange={(val) =>
                        setForm({ ...form, opening_cash_balance: val })
                      }
                    />
                  </div>

                  <div>
                    <label className="erp-label block text-[11px] text-[var(--ink-2)] mb-1">2. Chi tại trạm (Mua sổ, VT)</label>
                    <CurrencyInput
                      value={form.shift_expense_amount}
                      onChange={(val) =>
                        setForm({ ...form, shift_expense_amount: val })
                      }
                    />
                  </div>

                  <div>
                    <label className="erp-label block text-[11px] text-[var(--ink-2)] mb-1">3. Khách trả nợ tại trạm (+)</label>
                    <CurrencyInput
                      value={form.debt_collected_amount}
                      onChange={(val) =>
                        setForm({ ...form, debt_collected_amount: val })
                      }
                    />
                  </div>

                  <div>
                    <label className="erp-label block text-[var(--teal)] font-semibold mb-1">
                      4. Tiền nộp về Công ty (nếu chưa nộp để 0)
                    </label>
                    <CurrencyInput
                      value={form.bank_deposited}
                      onChange={(val) => setForm({ ...form, bank_deposited: val })}
                    />
                  </div>

                  {/* Đính kèm ảnh biên lai nộp tiền & ảnh đồng hồ cơ */}
                  <div className="sm:col-span-2 lg:col-span-4 grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 bg-[var(--teal-soft)]/35 border border-[var(--teal)]/25 rounded-[var(--radius-md)]">
                    <div>
                      <div className="flex justify-between items-center mb-1">
                        <label className="block text-[var(--ink)] font-medium text-xs">
                          Đính kèm Giấy nộp tiền / Biên lai (Chờ xác nhận)
                        </label>
                      </div>
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        onChange={(e) => handleImageUpload(e, 'deposit_receipt_img')}
                        className="w-full min-h-[36px] text-[11px] text-[var(--ink-2)] file:mr-2 file:py-1 file:px-2.5 file:rounded-[var(--radius-sm)] file:border file:border-[var(--line)] file:text-xs file:font-medium file:bg-[var(--surface)] file:text-[var(--teal)] hover:file:bg-[var(--surface-muted)] cursor-pointer"
                      />
                      {depositPreviewUrl && (
                        <div className="mt-1.5 flex items-center gap-2">
                          <img
                            src={depositPreviewUrl}
                            alt="Biên lai"
                            className="h-10 w-14 object-cover rounded-[var(--radius-sm)] border border-[var(--line)]"
                          />
                          <span className="text-[11px] text-[var(--ok)] font-medium">Đã chọn ảnh biên lai (tải Private Storage khi lưu)</span>
                        </div>
                      )}
                    </div>

                    <div>
                      <div className="flex justify-between items-center mb-1">
                        <label className="block text-[var(--ink)] font-medium text-xs">
                          Đính kèm Ảnh mặt đồng hồ cơ cuối ca
                        </label>
                      </div>
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        onChange={(e) => handleImageUpload(e, 'mech_meter_img')}
                        className="w-full min-h-[36px] text-[11px] text-[var(--ink-2)] file:mr-2 file:py-1 file:px-2.5 file:rounded-[var(--radius-sm)] file:border file:border-[var(--line)] file:text-xs file:font-medium file:bg-[var(--surface)] file:text-[var(--ink)] hover:file:bg-[var(--surface-muted)] cursor-pointer"
                      />
                      {mechPreviewUrl && (
                        <div className="mt-1.5 flex items-center gap-2">
                          <img
                            src={mechPreviewUrl}
                            alt="Đồng hồ cơ"
                            className="h-10 w-14 object-cover rounded-[var(--radius-sm)] border border-[var(--line)]"
                          />
                          <span className="text-[11px] text-[var(--ok)] font-medium">Đã chọn ảnh đồng hồ (tải Private Storage khi lưu)</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className="p-3 rounded-[var(--radius-md)] bg-[var(--fuel-soft)] border border-[var(--fuel)]/25 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div className="text-[var(--ink)]">
                    <span>
                      Tổng tiền hàng (Xăng + Nhớt): <span className="font-semibold erp-mono tabular-nums">{formatVND(liveShiftCalc.totalGrossRevenue)} ₫</span>
                    </span>
                    <span className="mx-2 text-[var(--mute)]">•</span>
                    <span>
                      Tiền mặt thực thu trong ca:{' '}
                      <span className="font-semibold erp-mono tabular-nums">{formatVND(liveShiftCalc.netCashGeneratedInShift)} ₫</span>
                    </span>
                  </div>
                  <div className="text-sm font-semibold text-[var(--fuel)] erp-mono tabular-nums">
                    Tiền còn giữ tại két trạm: {formatVND(liveShiftCalc.closingRetainedCash)} ₫
                  </div>
                </div>

                {/* Cảnh báo tiền mặt vượt hạn mức an toàn của trạm */}
                {liveShiftCalc.isSafeLimitExceeded && (
                  <div className="p-3 rounded-[var(--radius-md)] bg-[var(--fuel-soft)] border border-[var(--fuel)]/40 text-[var(--ink)] text-xs flex items-start gap-2.5">
                    <i className="ph ph-warning text-lg text-[var(--fuel)] shrink-0 mt-0.5"></i>
                    <div>
                      <span className="font-semibold text-[var(--fuel)] block">
                        Cảnh báo tồn két sắt vượt hạn mức an toàn trạm
                      </span>
                      <span className="text-[var(--ink-2)]">
                        Tiền mặt giữ lại tại két trạm ({formatVND(liveShiftCalc.closingRetainedCash)} ₫) đã vượt hạn mức tối đa cho phép ({formatVND(liveShiftCalc.safeLimit)} ₫). Đề nghị Cửa hàng trưởng nộp ngay vào tài khoản ngân hàng hoặc nộp về thủ quỹ.
                      </span>
                    </div>
                  </div>
                )}
                {/* Cảnh báo khóa sổ kỳ kế toán */}
                {isPeriodLocked && isPeriodLocked(form.shift_date) && (
                  <div className="p-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)]/30 text-[var(--flame)] text-xs font-medium flex items-center gap-2">
                    <i className="ph ph-lock text-base shrink-0"></i>
                    <span>
                      Kỳ kế toán đã khóa sổ (đến ngày {systemConfig?.accountingTax?.lockDate}). Không thể lập mới chứng từ vào kỳ đã khóa.
                    </span>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--line)]">
                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  onClick={() => {
                    setShowCreateModal(false);
                    setChainSuccessBanner('');
                  }}
                >
                  Đóng
                </Button>
                {!editingShiftId && (
                  <Button
                    type="submit"
                    variant="secondary"
                    size="lg"
                    disabled={isSavingShift || Boolean(isPeriodLocked && isPeriodLocked(form.shift_date)) || meterValidationIssues.errors.length > 0}
                    onClick={() => {
                      continueNextAfterSaveRef.current = true;
                    }}
                    className="!bg-emerald-600 hover:!bg-emerald-700 !text-white !border-emerald-600"
                    title="Lưu ca hiện tại, tự nối Cơ cuối → Cơ đầu & Điện tử cuối → Điện tử đầu và chuyển sang ca kế tiếp"
                  >
                    <i className={`ph ${isSavingShift ? 'ph-spinner animate-spin' : 'ph-fast-forward-circle'}`}></i>
                    <span>{isSavingShift ? 'Đang lưu...' : 'Lưu & Nhập tiếp ca kế tiếp (Nối đuôi)'}</span>
                  </Button>
                )}
                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  disabled={isSavingShift || Boolean(isPeriodLocked && isPeriodLocked(form.shift_date)) || meterValidationIssues.errors.length > 0}
                  onClick={() => {
                    continueNextAfterSaveRef.current = false;
                  }}
                >
                  <i className="ph ph-check-circle"></i>
                  <span>{editingShiftId ? 'Cập nhật ca M16' : 'Lưu bảng giao ca & Đóng'}</span>
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: XEM & IN BIÊN BẢN GIAO CA CHI TIẾT VÒI BƠM */}
      {selectedShiftDetail && (
        <div className="fixed inset-0 bg-[#12232B]/40 z-50 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] max-w-3xl w-full border border-[var(--line)] overflow-hidden">
            <div className="px-5 py-4 bg-[var(--surface)] border-b border-[var(--line)] flex items-center justify-between gap-3">
              <div>
                <span className="text-xs text-[var(--teal)] font-medium erp-mono">
                  {selectedShiftDetail.station_code} • {selectedShiftDetail.shift_date}
                </span>
                <h3 className="text-[16px] font-semibold text-[var(--ink)]">
                  Biên bản báo cáo bán hàng & giao ca ({selectedShiftDetail.seller_name || selectedShiftDetail.manager_name})
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => window.print()}
                >
                  <i className="ph ph-printer"></i>
                  <span>In biên bản</span>
                </Button>
                <button
                  type="button"
                  onClick={() => setSelectedShiftDetail(null)}
                  className="w-8 h-8 rounded-[var(--radius-sm)] text-[var(--ink-2)] hover:bg-[var(--surface-muted)] flex items-center justify-center cursor-pointer"
                >
                  <i className="ph ph-x text-lg"></i>
                </button>
              </div>
            </div>

            <div className="p-5 space-y-4 text-xs max-h-[75vh] overflow-y-auto">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[var(--surface-muted)] p-3.5 rounded-[var(--radius-md)] border border-[var(--line)]">
                <div>
                  <span className="text-[11px] text-[var(--ink-2)] block">Tổng tiền hàng</span>
                  <span className="font-semibold text-[var(--ink)] text-sm tabular-nums">
                    {formatVND(selectedShiftDetail.egas_revenue)} ₫
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-[var(--ink-2)] block">Công nợ ký sổ</span>
                  <span className="font-semibold text-[var(--ink)] text-sm tabular-nums">
                    {formatVND(selectedShiftDetail.credit_sales_amount)} ₫
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-[var(--ink-2)] block">Đã nộp về Cty</span>
                  <span className="font-semibold text-[var(--ok)] text-sm tabular-nums">
                    {formatVND(selectedShiftDetail.bank_deposited)} ₫
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-[var(--ink-2)] block">Còn giữ tại trạm</span>
                  <span className="font-semibold text-[var(--fuel)] text-sm tabular-nums">
                    {formatVND(selectedShiftDetail.cash_handed_over)} ₫
                  </span>
                </div>
              </div>

              {/* 4 KÊNH THỰC THU DOANH THU CA */}
              <div className="p-3.5 bg-[var(--surface-muted)] rounded-[var(--radius-md)] border border-[var(--line)] space-y-2.5">
                <div className="flex items-center justify-between text-xs font-semibold text-[var(--ink)]">
                  <span>Đối chiếu 4 kênh thực thu doanh thu (M16)</span>
                  <Badge
                    tone={Math.abs(Number(selectedShiftDetail.balance_diff || 0)) <= 10000 ? 'ok' : 'flame'}
                    variant="soft"
                  >
                    {Math.abs(Number(selectedShiftDetail.balance_diff || 0)) <= 10000
                      ? 'Cân đối dung sai bo tiền'
                      : `Lệch ${formatVND(selectedShiftDetail.balance_diff)} ₫`}
                  </Badge>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div className="p-2.5 bg-[var(--surface)] rounded-[var(--radius-sm)] border border-[var(--line)]">
                    <span className="text-[var(--ink-2)] block text-[11px]">1. Tiền mặt tại vòi (1111)</span>
                    <span className="font-semibold text-[var(--ink)] tabular-nums">
                      {formatVND(selectedShiftDetail.cash_collected || (Number(selectedShiftDetail.egas_revenue || 0) - Number(selectedShiftDetail.credit_sales_amount || 0) - Number(selectedShiftDetail.customer_bank_transfer || 0)))} ₫
                    </span>
                  </div>
                  <div className="p-2.5 bg-[var(--surface)] rounded-[var(--radius-sm)] border border-[var(--teal)]/30">
                    <span className="text-[var(--teal)] block text-[11px]">2. CK thẳng QR (1121)</span>
                    <span className="font-semibold text-[var(--teal)] tabular-nums">
                      {formatVND(selectedShiftDetail.qr_transfer_collected || selectedShiftDetail.customer_bank_transfer || 0)} ₫
                    </span>
                  </div>
                  <div className="p-2.5 bg-[var(--surface)] rounded-[var(--radius-sm)] border border-[var(--ok)]/30">
                    <span className="text-[var(--ok)] block text-[11px]">3. Cà thẻ POS (131-POS)</span>
                    <span className="font-semibold text-[var(--ok)] tabular-nums">
                      {formatVND(selectedShiftDetail.pos_card_collected || 0)} ₫
                    </span>
                  </div>
                  <div className="p-2.5 bg-[var(--surface)] rounded-[var(--radius-sm)] border border-[var(--line)]">
                    <span className="text-[var(--ink-2)] block text-[11px]">4. B2B Ký nợ (131)</span>
                    <span className="font-semibold text-[var(--ink)] tabular-nums">
                      {formatVND(selectedShiftDetail.b2b_credit_sales || selectedShiftDetail.credit_sales_amount || 0)} ₫
                    </span>
                  </div>
                </div>
                {selectedShiftDetail.discrepancy_reason && (
                  <div className="p-2.5 bg-[var(--flame-soft)] rounded-[var(--radius-sm)] border border-[var(--flame)]/25 text-[11px] text-[var(--flame)]">
                    <span className="font-semibold">Lý do giải trình lệch dòng tiền:</span> {selectedShiftDetail.discrepancy_reason}
                  </div>
                )}
              </div>

              {selectedShiftDetail.shift_credit_items?.length > 0 && (
                <div>
                  <p className="font-semibold text-[var(--ink)] mb-1.5">
                    Chi tiết khách hàng ký sổ công nợ trong ca
                  </p>
                  <div className="space-y-1.5">
                    {selectedShiftDetail.shift_credit_items.map((c, i) => (
                      <div
                        key={i}
                        className="flex justify-between p-2.5 rounded-[var(--radius-sm)] bg-[var(--surface-muted)] border border-[var(--line)]"
                      >
                        <span>
                          <span className="font-semibold text-[var(--ink)]">{c.company_name}</span> (Xe: <span className="erp-mono">{c.vehicle_plate}</span>)
                        </span>
                        <span className="font-semibold text-[var(--ink)] tabular-nums">
                          {c.volume_liters} Lít — {formatVND(c.amount)} ₫
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Thông tin nộp tiền về công ty & Ảnh đính kèm */}
              {Number(selectedShiftDetail.bank_deposited) > 0 && (
                <div className="p-4 bg-[var(--teal-soft)]/35 border border-[var(--teal)]/25 rounded-[var(--radius-md)] space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-[var(--ink)] block text-xs">
                        Quy trình nộp tiền ca (1111-CHxx → 1121 / 1111-VP)
                      </span>
                      <p className="text-[11px] text-[var(--ink-2)] mt-0.5">
                        Số tiền đã nộp:{' '}
                        <span className="font-semibold text-[var(--ok)] tabular-nums">{formatVND(selectedShiftDetail.bank_deposited)} ₫</span>{' '}
                        • Trạng thái: <span className="erp-mono font-medium">{selectedShiftDetail.bank_deposit_status === 'CONFIRMED' ? `Đã xác nhận (Nợ 1121 / Có 1111.${selectedShiftDetail.station_code})` : 'Chờ Kế toán xác nhận (Tiền nằm két trạm)'}</span>
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      {selectedShiftDetail.bank_deposit_status === 'CONFIRMED' ? (
                        <Badge tone="ok" variant="soft">
                          <i className="ph ph-check"></i>
                          <span>Đã khớp Báo Có{selectedShiftDetail.target_bank_account ? ` (TK ${selectedShiftDetail.target_bank_account})` : ''}</span>
                        </Badge>
                      ) : (
                        <div className="flex items-center gap-2">
                          <Badge tone="fuel" variant="soft">
                            <i className="ph ph-clock"></i>
                            <span>Chờ Kế toán xác nhận</span>
                          </Badge>
                          {['ACCOUNTANT', 'DIRECTOR'].includes(userProfile?.role_code) && (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                setConfirmingShift(selectedShiftDetail);
                                setConfirmedDepositAmount(selectedShiftDetail.bank_deposited || '');
                                setDepositDestination('BANK');
                                setTargetBank('1121.VCB');
                              }}
                              className="!border-[var(--teal)] !text-[var(--teal)]"
                            >
                              <i className="ph ph-check-circle"></i>
                              <span>Xác nhận tiền đã vào TK</span>
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Ảnh đính kèm (Signed URL từ Private Bucket erp-attachments) */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    {(selectedShiftDetail.deposit_receipt_path || selectedShiftDetail.deposit_receipt_img) ? (
                      <div className="border border-[var(--line)] bg-[var(--surface)] p-2.5 rounded-[var(--radius-sm)] flex items-center justify-between gap-3">
                        <div>
                          <span className="font-medium text-[var(--ink)] block text-[11px]">
                            Biên lai nộp tiền ngân hàng
                          </span>
                          <span className="text-[11px] text-[var(--mute)]">Lưu trữ bảo mật (Signed URL)</span>
                        </div>
                        <PrivateAttachmentPreview
                          storagePath={selectedShiftDetail.deposit_receipt_path || selectedShiftDetail.deposit_receipt_img}
                          label="Xem biên lai"
                        />
                      </div>
                    ) : (
                      <div className="border border-dashed border-[var(--line)] p-2.5 rounded-[var(--radius-sm)] text-center text-[var(--mute)] text-[11px]">
                        Chưa đính kèm ảnh biên lai nộp tiền
                      </div>
                    )}

                    {(selectedShiftDetail.mech_meter_photo_path || selectedShiftDetail.mech_meter_img) ? (
                      <div className="border border-[var(--line)] bg-[var(--surface)] p-2.5 rounded-[var(--radius-sm)] flex items-center justify-between gap-3">
                        <div>
                          <span className="font-medium text-[var(--ink)] block text-[11px]">
                            Ảnh mặt đồng hồ cơ cuối ca
                          </span>
                          <span className="text-[11px] text-[var(--mute)]">Đối chiếu Totalizer (Signed URL)</span>
                        </div>
                        <PrivateAttachmentPreview
                          storagePath={selectedShiftDetail.mech_meter_photo_path || selectedShiftDetail.mech_meter_img}
                          label="Xem đồng hồ cơ"
                        />
                      </div>
                    ) : (
                      <div className="border border-dashed border-[var(--line)] p-2.5 rounded-[var(--radius-sm)] text-center text-[var(--mute)] text-[11px]">
                        Chưa đính kèm ảnh mặt đồng hồ cơ
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="p-3 bg-[var(--surface-muted)] rounded-[var(--radius-sm)] border border-[var(--line)] text-[var(--ink-2)]">
                <span className="font-semibold text-[var(--ink)]">Ghi chú ca trực:</span> {selectedShiftDetail.note}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: XÁC NHẬN TIỀN NỘP VỀ CÔNG TY */}
      {confirmingShift && (
        <div className="fixed inset-0 bg-[#12232B]/40 z-50 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] max-w-md w-full border border-[var(--line)] overflow-hidden">
            <div className="px-5 py-4 bg-[var(--surface)] border-b border-[var(--line)] flex items-center justify-between gap-2">
              <h3 className="text-[15px] font-semibold text-[var(--ink)] flex items-center gap-2">
                <i className="ph ph-hand-coins text-[var(--teal)]"></i>
                <span>Xác nhận tiền nộp về công ty (1111 → 1121 / 1111-VP)</span>
              </h3>
              <button
                type="button"
                onClick={() => setConfirmingShift(null)}
                className="w-8 h-8 rounded-[var(--radius-sm)] text-[var(--ink-2)] hover:bg-[var(--surface-muted)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-base"></i>
              </button>
            </div>
            <form onSubmit={handleConfirmDepositSubmit} className="p-5 space-y-4 text-xs">
              <div className="p-3 bg-[var(--fuel-soft)] border border-[var(--fuel)]/25 rounded-[var(--radius-md)] space-y-1">
                <p className="font-medium text-[var(--ink)]">
                  Xác nhận tiền nộp từ trạm: <span className="font-semibold">{confirmingShift.station_code} - {confirmingShift.station_name}</span>
                </p>
                <p className="text-[var(--ink-2)]">Ngày chốt ca: <span className="font-medium text-[var(--ink)]">{confirmingShift.shift_date}</span> • Ca: <span className="font-medium text-[var(--ink)]">{confirmingShift.shift_type}</span></p>
                <p className="text-[var(--ink-2)]">
                  Số tiền nộp theo bảng kê ca:{' '}
                  <span className="text-sm font-semibold text-[var(--teal)] tabular-nums">
                    {formatVND(confirmingShift.bank_deposited)} ₫
                  </span>
                </p>
              </div>

              <div>
                <label className="erp-label block font-medium text-[var(--ink)] mb-1">
                  Số tiền thực tế nhận được (VNĐ) *
                </label>
                <CurrencyInput
                  required
                  value={confirmedDepositAmount}
                  onChange={(val) => setConfirmedDepositAmount(val)}
                  placeholder="Nhập số tiền thực tế nhận..."
                />
              </div>

              <div>
                <label className="erp-label block font-medium text-[var(--ink)] mb-1.5">
                  Hình thức tiếp nhận tiền nộp
                </label>
                <div className="soft-segmented grid grid-cols-2 w-full">
                  <button
                    type="button"
                    onClick={() => setDepositDestination('BANK')}
                    className={`soft-segmented-btn justify-center ${depositDestination === 'BANK' ? 'active' : ''}`}
                  >
                    <i className="ph ph-bank"></i>
                    <span>Báo Có Ngân hàng</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDepositDestination('OFFICE_CASH')}
                    className={`soft-segmented-btn justify-center ${depositDestination === 'OFFICE_CASH' ? 'active' : ''}`}
                  >
                    <i className="ph ph-vault"></i>
                    <span>Quỹ Tiền Mặt VP</span>
                  </button>
                </div>
              </div>

              {depositDestination === 'BANK' && (
                <div>
                  <label className="erp-label block font-medium text-[var(--ink)] mb-1">
                    Chọn tài khoản ngân hàng đã Báo Có (TK Nợ 1121.*)
                  </label>
                  <select
                    value={targetBank}
                    onChange={(e) => setTargetBank(e.target.value)}
                    className="erp-input w-full"
                  >
                    {(Array.isArray(systemConfig?.bankAccounts) && systemConfig.bankAccounts.length > 0
                      ? systemConfig.bankAccounts
                      : [
                          { sub_account: '1121-SHB', bank_name: 'Shinhan Bank' },
                          { sub_account: '1121-ACB', bank_name: 'ACB' },
                          { sub_account: '1121-MB', bank_name: 'MB Bank' },
                        ]
                    ).map((b) => {
                      const acc = b.sub_account || b.account_code || '1121';
                      return (
                        <option key={acc} value={acc}>
                          TK {acc} - {b.bank_name || b.short_name || acc}{b.account_no ? ` (${b.account_no})` : ''}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}

              <div className="p-3 bg-[var(--surface-muted)] border border-[var(--line)] rounded-[var(--radius-md)] text-[var(--ink-2)] leading-relaxed">
                <p className="font-semibold text-[var(--ink)] mb-1">Bút toán kế toán tự động sinh (Trực tiếp, không qua TK 113)</p>
                <p className="erp-mono font-semibold text-[var(--teal)] tabular-nums">
                  Nợ TK {depositDestination === 'OFFICE_CASH' ? '1111-VP (Quỹ Tiền Mặt VP)' : targetBank} :{' '}
                  {formatVND(confirmedDepositAmount || confirmingShift.bank_deposited)} ₫
                </p>
                <p className="erp-mono font-semibold text-[var(--ink)] tabular-nums">
                  Có TK 1111.{confirmingShift.station_code} (Két sắt trạm) : {formatVND(confirmedDepositAmount || confirmingShift.bank_deposited)} ₫
                </p>
                <p className="text-[11px] text-[var(--mute)] mt-1">
                  {depositDestination === 'OFFICE_CASH'
                    ? '(Ghi giảm trực tiếp quỹ két trạm, nhập quỹ tiền mặt tại Văn phòng Công ty, tự động sinh Phiếu Thu PT-YYMM-xxxx)'
                    : '(Ghi giảm trực tiếp quỹ két trạm, tiền chính thức vào Sổ Cái ngân hàng 1121, tự động sinh Giấy Báo Có BC-YYMM-xxxx)'}
                </p>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-[var(--line)]">
                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  onClick={() => setConfirmingShift(null)}
                >
                  Hủy
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                >
                  <i className="ph ph-check"></i>
                  <span>Xác nhận duyệt nhận tiền</span>
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 4: XEM ẢNH PHÓNG TO (BIÊN LAI NH / ĐỒNG HỒ CƠ) */}
      {previewImg && (
        <div className="fixed inset-0 bg-[#12232B]/55 z-50 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] max-w-2xl w-full border border-[var(--line)] overflow-hidden">
            <div className="px-5 py-3.5 bg-[var(--surface)] border-b border-[var(--line)] flex items-center justify-between gap-2">
              <h3 className="font-semibold text-[15px] text-[var(--ink)] flex items-center gap-2">
                <i className="ph ph-image text-[var(--teal)]"></i>
                <span>{previewImg.title}</span>
              </h3>
              <button
                type="button"
                onClick={() => setPreviewImg(null)}
                className="w-8 h-8 rounded-[var(--radius-sm)] text-[var(--ink-2)] hover:bg-[var(--surface-muted)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-base"></i>
              </button>
            </div>
            <div className="p-4 bg-[var(--surface-muted)] flex items-center justify-center max-h-[75vh] overflow-auto">
              <img
                src={previewImg.src}
                alt={previewImg.title}
                className="max-h-[70vh] max-w-full rounded-[var(--radius-md)] border border-[var(--line)] object-contain"
              />
            </div>
          </div>
        </div>
      )}

      {/* Modal In A4 Báo Cáo Chốt Ca Bán Hàng Hằng Ngày gửi Sếp */}
      {executivePrintShift && (
        <ShiftDailyExecutivePrintModal
          shift={executivePrintShift}
          cashDeposits={cashDeposits}
          shiftLogs={shiftLogs}
          purchaseInvoices={purchaseInvoices}
          tankDeliveries={tankDeliveries}
          openingBalances={openingBalances}
          itemsCatalog={itemsCatalog}
          onClose={() => setExecutivePrintShift(null)}
        />
      )}

      {/* Modal Ghi nhanh Phiếu lấy hàng B2B (Xe đổ công nợ tại trụ bơm / điện thoại) */}
      <QuickFuelPickupModal
        isOpen={showQuickPickupModal}
        onClose={() => setShowQuickPickupModal(false)}
        defaultStationId={userProfile.station_id || form.station_id || (stationFilter !== 'ALL' ? stationFilter : stations[0]?.id || '')}
        defaultDate={showCreateModal ? form.shift_date : getTodayVN()}
        onSaved={(savedPickup) => {
          if (quickPickupAppendToM16 && savedPickup) {
            const matchedCust = availableCreditCustomers.find(
              (c) =>
                String(c.id) === String(savedPickup.b2b_customer_id || savedPickup.customer_id) ||
                (savedPickup.partner_id && String(c.partner_id || c.id) === String(savedPickup.partner_id))
            );
            const newRow = {
              pickup_id: savedPickup.id || null,
              customer_id: matchedCust ? String(matchedCust.id) : String(savedPickup.customer_id || ''),
              vehicle_plate: [savedPickup.vehicle_plate, savedPickup.driver_name].filter(Boolean).join(' • '),
              fuel_type: savedPickup.fuel_type || 'DO_005S',
              volume_liters: Number(savedPickup.volume_liters || 0),
              amount: Math.round(Number(savedPickup.amount || 0)),
            };
            setCreditRows((prev) => {
              const cleaned = prev.filter((r) => r.customer_id || Number(r.amount || 0) > 0);
              const next = [...cleaned, newRow];
              const nextTotal = next.reduce((s, r) => s + Number(r.amount || 0), 0);
              setForm((f) => ({ ...f, b2b_credit_sales: nextTotal }));
              return next;
            });
            if (savedPickup.id) {
              setPulledPickupIds((prev) => Array.from(new Set([...prev, savedPickup.id])));
            }
            setPulledB2bNotice(
              `✓ Đã ghi phiếu ${savedPickup.short_name || savedPickup.company_name} (${formatVND(savedPickup.amount)} ₫) và tự thêm vào Mục III!`
            );
          } else if (savedPickup) {
            setConfirmSuccessBanner(
              `✓ Đã lưu phiếu lấy hàng B2B: ${savedPickup.short_name || savedPickup.company_name} — ${formatVND(savedPickup.amount)} ₫. Đến giờ chốt ca M16 bấm "Kéo công nợ B2B" là tự khớp!`
            );
            setTimeout(() => setConfirmSuccessBanner(''), 6000);
          }
        }}
      />

      {/* Modal Mở khóa sửa chứng từ */}
      <DocumentUnlockModal
        isOpen={Boolean(unlockingDoc)}
        docInfo={unlockingDoc}
        onClose={() => setUnlockingDoc(null)}
        onConfirm={async (reason) => {
          if (!unlockingDoc) return;
          if (unlockingDoc.collection === 'daily_reconciliations') {
            const res = await unlockDailyReconciliation(unlockingDoc.id, reason, userProfile);
            if (res?.success) {
              setUnlockingDoc(null);
              setLocalEgasInvoices(null);
              setReconActionMsg('Đã mở khóa bảng đối chiếu về Bản Nháp thành công. Các bút toán kế toán liên quan đã được gỡ bỏ.');
              setTimeout(() => setReconActionMsg(''), 6000);
            } else {
              setErrorBanner(res?.message || 'Có lỗi xảy ra khi mở khóa đối chiếu.');
            }
          } else {
            const res = unlockDocument(unlockingDoc.collection, unlockingDoc.id, reason, userProfile);
            if (res?.success) {
              setUnlockingDoc(null);
            } else {
              setErrorBanner(res?.message || 'Có lỗi xảy ra khi mở khóa chứng từ.');
            }
          }
        }}
      />
    </div>
  );
}