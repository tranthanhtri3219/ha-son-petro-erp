import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { STANDARD_FUELS } from '../../utils/fuelMatcher';
import { calculateDispenserLiters, calculateNetSoldLiters } from '../../utils/fuelVolumeFormula';
import { getTodayVN } from '../../utils/vnDate';
import CurrencyInput from '../CurrencyInput';
import {
  enqueueOfflineShift,
  getPendingShiftCount,
  syncPendingShifts,
  registerOfflineShiftAutoSync,
  ensureShiftIdempotencyKey,
} from '../../utils/offlineShiftQueue';
import { getAllowedStations } from '../../utils/appSafetyGuards';
import { isSupabaseMode } from '../../utils/dataMode';
import {
  sameStationId,
  buildShiftNozzlesForStation,
} from '../../services/stationInfrastructureService';
import { computeNozzleReading } from '../../utils/erpHelpers';

const SHIFT_LABELS = {
  CA_SANG: 'Ca Sáng (06:00 - 14:00)',
  CA_CHIEU: 'Ca Chiều (14:00 - 22:00)',
  CA_NGAY: 'Chốt Ca Nguyên Ngày (00:00)',
  CHOT_DOI_GIA_15H: 'Chốt Cắt Ca Đổi Giá (15:00)',
};

const DEFAULT_NOZZLE_TEMPLATE = (retailPrices) => [
  { pump_no: 1, nozzle_no: 1, fuel_type: 'RON95_III', fuel_label: 'Xăng E10 RON 95-III (Vòi 1)', is_internal: false, mech_open: 0, elec_open: 0, unit_price: retailPrices?.RON95_III || 0 },
  { pump_no: 2, nozzle_no: 4, fuel_type: 'DO_005S', fuel_label: 'Dầu DO 0,05S-II (Vòi 4)', is_internal: false, mech_open: 0, elec_open: 0, unit_price: retailPrices?.DO_005S || 0 },
  { pump_no: 3, nozzle_no: 6, fuel_type: 'RON95_III', fuel_label: 'Xăng E10 RON 95-III (Vòi 6)', is_internal: false, mech_open: 0, elec_open: 0, unit_price: retailPrices?.RON95_III || 0 },
  { pump_no: 5, nozzle_no: 10, fuel_type: 'RON95_V', fuel_label: 'Xăng E10 RON 95-V (Vòi 10)', is_internal: false, mech_open: 0, elec_open: 0, unit_price: retailPrices?.RON95_V || retailPrices?.RON95_III || 0 },
  { pump_no: 6, nozzle_no: 12, fuel_type: 'DO_005S', fuel_label: 'Dầu DO 0,05S (Vòi 12 - CPNB)', is_internal: true, mech_open: 0, elec_open: 0, unit_price: 0 },
  { pump_no: 7, nozzle_no: 13, fuel_type: 'DO_0001S', fuel_label: 'Dầu DO 0,001S-V (Vòi 13)', is_internal: false, mech_open: 0, elec_open: 0, unit_price: retailPrices?.DO_0001S || 0 },
];

export default function MobileShiftWizard({ onShiftCompleted, setActiveTab }) {
  const { userProfile } = useAuth();
  const {
    stations = [],
    tankBaremTables = [],
    pumpNozzles = [],
    shiftLogs = [],
    currentRetailPrices = {},
    getStationRetailPrice,
    getRetailPriceAt,
    createShiftLog,
    compressFieldImage,
    systemConfig,
  } = useData();

  const shiftRoundingTolerance = Number(systemConfig?.accountingTax?.shift_rounding_tolerance ?? 5000);

  // Trạm phụ trách (Fail-closed cho STATION_MGR / SALES nếu chưa gán trạm hợp lệ)
  const allowedStations = useMemo(() => getAllowedStations(userProfile, stations), [userProfile, stations]);
  const [stationId, setStationId] = useState(() => {
    const firstAllowed = getAllowedStations(userProfile, stations)[0];
    if (firstAllowed) return firstAllowed.id;
    if (['DIRECTOR', 'ACCOUNTANT'].includes(String(userProfile?.role_code || '').toUpperCase())) {
      return stations[0]?.id ?? '';
    }
    return '';
  });

  useEffect(() => {
    if (!stationId && allowedStations.length > 0) {
      setStationId(allowedStations[0].id);
    }
  }, [stationId, allowedStations]);

  const [currentStep, setCurrentStep] = useState(1); // 1: Số vòi | 2: Thu tiền | 3: Xác nhận
  const [shiftDate, setShiftDate] = useState(() => getTodayVN());
  const [shiftType, setShiftType] = useState('CA_NGAY');
  const [isPriceChangeCut, setIsPriceChangeCut] = useState(false);
  const [isDraftRestored, setIsDraftRestored] = useState(false);
  const [expandedAdvanced, setExpandedAdvanced] = useState({}); // toggle CPNB / Bơm kiểm định per nozzle
  const [nozzleInputs, setNozzleInputs] = useState({});
  const [channels, setChannels] = useState({
    qr_transfer: 0,
    pos_card: 0,
    b2b_credit: 0,
    cash_collected: 0,
    bank_deposited: 0,
  });
  const [submitSuccessMsg, setSubmitSuccessMsg] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);
  const [isSyncingOffline, setIsSyncingOffline] = useState(false);

  // Giữ đối tượng File nén tạm trong RAM (upload erp-attachments lúc Gửi) + preview tạm có revokeObjectURL
  // TUYỆT ĐỐI không lưu vào nozzleInputs, payload DB hay localStorage draft
  const [pendingPhotoFiles, setPendingPhotoFiles] = useState({});
  const [photoPreviewUrls, setPhotoPreviewUrls] = useState({});
  const photoPreviewUrlsRef = useRef({});
  photoPreviewUrlsRef.current = photoPreviewUrls;

  useEffect(() => {
    return () => {
      Object.values(photoPreviewUrlsRef.current || {}).forEach((url) => {
        if (url) URL.revokeObjectURL(url);
      });
    };
  }, []);

  const clearPendingMobilePhotos = () => {
    Object.values(photoPreviewUrlsRef.current || {}).forEach((url) => {
      if (url) URL.revokeObjectURL(url);
    });
    setPendingPhotoFiles({});
    setPhotoPreviewUrls({});
  };

  const sanitizeNozzleInputsForDraft = (rawInputs = {}) => {
    const clean = {};
    Object.entries(rawInputs || {}).forEach(([k, val]) => {
      if (!val || typeof val !== 'object') return;
      const entry = {};
      Object.entries(val).forEach(([field, fieldVal]) => {
        if (/img|photo|preview|file/i.test(field)) return;
        if (typeof fieldVal === 'string' && /^(data:|blob:)/i.test(fieldVal.trim())) return;
        entry[field] = fieldVal;
      });
      if (Object.keys(entry).length > 0) clean[k] = entry;
    });
    return clean;
  };

  const draftStorageKey = `hsp_erp_v29_mobile_shift_draft_${stationId}`;

  // Đồng bộ hàng đợi ca Offline IndexedDB khi có mạng trở lại
  useEffect(() => {
    let mounted = true;
    const refreshCount = async () => {
      try {
        const cnt = await getPendingShiftCount();
        if (mounted) setPendingOfflineCount(cnt);
      } catch {
        // ignore IDB init edge cases
      }
    };
    refreshCount();

    const unregister = registerOfflineShiftAutoSync(
      (queuedPayload) => createShiftLog(queuedPayload),
      (summary) => {
        if (!mounted) return;
        setPendingOfflineCount(summary.remainingCount);
        if (summary.syncedCount > 0) {
          setSubmitSuccessMsg(
            `✓ Đã tự động đồng bộ ${summary.syncedCount} ca M16 từ hàng đợi Offline lên máy chủ!`
          );
        }
      }
    );
    return () => {
      mounted = false;
      unregister();
    };
  }, [createShiftLog]);

  const handleManualOfflineSync = async () => {
    if (isSyncingOffline) return;
    setIsSyncingOffline(true);
    try {
      const summary = await syncPendingShifts((queuedPayload) => createShiftLog(queuedPayload));
      setPendingOfflineCount(summary.remainingCount);
      if (summary.syncedCount > 0) {
        setSubmitSuccessMsg(
          `✓ Đã đồng bộ thành công ${summary.syncedCount} ca M16 đang chờ!`
        );
      } else if (summary.failedCount > 0) {
        setSubmitError(
          `Chưa thể đồng bộ ${summary.failedCount} ca do kết nối máy chủ chưa ổn định. Vui lòng thử lại khi có sóng 4G/Wifi.`
        );
      }
    } finally {
      setIsSyncingOffline(false);
    }
  };

  // 1. Tự động khôi phục bản nháp từ localStorage khi mount hoặc đổi trạm
  useEffect(() => {
    try {
      const savedDraftStr = localStorage.getItem(draftStorageKey);
      if (savedDraftStr) {
        const draft = JSON.parse(savedDraftStr);
        if (draft && typeof draft === 'object') {
          if (draft.shiftDate) setShiftDate(draft.shiftDate);
          if (draft.shiftType) setShiftType(draft.shiftType);
          if (draft.isPriceChangeCut !== undefined) setIsPriceChangeCut(draft.isPriceChangeCut);
          if (draft.nozzleInputs && Object.keys(draft.nozzleInputs).length > 0) {
            setNozzleInputs(sanitizeNozzleInputsForDraft(draft.nozzleInputs));
          }
          if (draft.channels) setChannels(draft.channels);
          setIsDraftRestored(true);
        }
      }
    } catch (e) {
      console.warn('Lỗi đọc bản nháp chốt ca mobile:', e);
    }
  }, [draftStorageKey]);

  // 2. Cơ chế Auto-save Draft vào localStorage (lọc sạch tuyệt đối mọi field ảnh / blob: / data:)
  useEffect(() => {
    try {
      const cleanNozzleInputs = sanitizeNozzleInputsForDraft(nozzleInputs);
      const draftData = {
        stationId,
        shiftDate,
        shiftType,
        isPriceChangeCut,
        nozzleInputs: cleanNozzleInputs,
        channels,
        savedAt: new Date().toISOString(),
      };
      localStorage.setItem(draftStorageKey, JSON.stringify(draftData));
    } catch (e) {
      console.warn('Lỗi ghi bản nháp chốt ca mobile:', e);
    }
  }, [draftStorageKey, stationId, shiftDate, shiftType, isPriceChangeCut, nozzleInputs, channels]);

  const handleClearDraft = () => {
    try {
      localStorage.removeItem(draftStorageKey);
      clearPendingMobilePhotos();
      setNozzleInputs({});
      setChannels({
        qr_transfer: 0,
        pos_card: 0,
        b2b_credit: 0,
        cash_collected: 0,
        bank_deposited: 0,
      });
      setIsDraftRestored(false);
    } catch (e) {
      console.warn('Lỗi xóa nháp:', e);
    }
  };

  // Danh sách vòi bơm thực tế từ pump_nozzles cho Trạm (0 vòi giả ở chế độ Supabase)
  const baseNozzleList = useMemo(() => {
    const base = buildShiftNozzlesForStation({
      stationId,
      pumpNozzles,
      tanks: tankBaremTables,
      shiftLogs,
      shiftTimestamp: new Date(`${shiftDate || getTodayVN()}T12:00:00+07:00`).getTime(),
      getRetailPriceAt,
      currentRetailPrices,
      isSupabase: isSupabaseMode(),
      localFallbackTemplate: DEFAULT_NOZZLE_TEMPLATE,
    });
    return base.map((nz) => {
      const custom = nozzleInputs[nz.nozzle_no] || {};
      const unit_price = nz.is_internal
        ? 0
        : Number(
            nz.unit_price ||
              (getStationRetailPrice
                ? getStationRetailPrice(nz.fuel_type, stationId)
                : currentRetailPrices?.[nz.fuel_type] || 0)
          );

      const mech_open = custom.mech_open !== undefined ? Number(custom.mech_open) : Number(nz.mech_open);
      const mech_close = custom.mech_close !== undefined ? Number(custom.mech_close) : (custom.elec_close ? Math.round(Number(custom.elec_close)) : Number(nz.mech_open));
      
      const elec_open = custom.elec_open !== undefined ? Number(custom.elec_open) : Number(nz.elec_open);
      const elec_close = custom.elec_close !== undefined ? Number(custom.elec_close) : Number(nz.elec_open);

      const calReturn = Number(custom.calibration_return_liters || 0);
      const computed = computeNozzleReading(
        {
          ...nz,
          mech_open,
          mech_close,
          elec_open,
          elec_close,
          venting_liters: 0,
          calibration_return_liters: calReturn,
          unit_price,
        },
        currentRetailPrices
      );

      const rawSold = Number(computed.raw_elec_liters || 0);
      const internalLiters = Number(custom.internal_liters || (nz.is_internal ? rawSold : 0));
      const sold_liters = nz.is_internal ? 0 : computed.sold_liters;
      const amount = nz.is_internal ? 0 : computed.amount;

      // Cảnh báo gõ nhầm (có tính ngưỡng quay vòng đồng hồ)
      const meterMax = Number(nz.meter_max_value || 0);
      const isValidRollover = (openV, closeV) => meterMax > 0 && openV >= meterMax * 0.8 && closeV < openV;
      const isElecDecreased = elec_close > 0 && elec_close < elec_open && !isValidRollover(elec_open, elec_close);
      const isMechDecreased = mech_close > 0 && mech_close < mech_open && !isValidRollover(mech_open, mech_close);
      const isExcessVolume = rawSold > 10000;
      const isMechElecDiffLarge = mech_close !== mech_open && elec_close !== elec_open && Math.abs(computed.diff_mech_elec || 0) > 5;

      return {
        ...nz,
        mech_open,
        mech_close,
        elec_open,
        elec_close,
        unit_price: computed.unit_price,
        calibration_return_liters: calReturn,
        calibration_note: custom.calibration_note || '',
        internal_liters: internalLiters,
        sold_liters,
        amount,
        has_pending_photo: Boolean(pendingPhotoFiles[nz.nozzle_id || nz.id || String(nz.nozzle_no)]),
        isElecDecreased,
        isMechDecreased,
        isExcessVolume,
        isMechElecDiffLarge,
        isModified: custom.elec_close !== undefined && Number(custom.elec_close) !== Number(nz.elec_open),
      };
    });
  }, [
    stationId,
    shiftDate,
    pumpNozzles,
    tankBaremTables,
    shiftLogs,
    getRetailPriceAt,
    currentRetailPrices,
    nozzleInputs,
    getStationRetailPrice,
  ]);

  // Đếm tiến độ vòi đã nhập
  const filledCount = useMemo(() => {
    return baseNozzleList.filter((nz) => nz.isModified || (nz.elec_close > nz.elec_open)).length;
  }, [baseNozzleList]);

  // Tổng doanh thu vòi bán
  const totalFuelRevenue = useMemo(() => {
    return baseNozzleList.reduce((sum, nz) => sum + nz.amount, 0);
  }, [baseNozzleList]);

  const totalFuelLiters = useMemo(() => {
    return baseNozzleList.reduce((sum, nz) => sum + nz.sold_liters, 0);
  }, [baseNozzleList]);

  // Tổng tiền thu 4 kênh
  const totalCollected = useMemo(() => {
    return (
      Number(channels.cash_collected || 0) +
      Number(channels.qr_transfer || 0) +
      Number(channels.pos_card || 0) +
      Number(channels.b2b_credit || 0)
    );
  }, [channels]);

  // Độ lệch giữa Doanh thu và Tiền thu
  const revenueDiscrepancy = useMemo(() => {
    return totalCollected - totalFuelRevenue;
  }, [totalCollected, totalFuelRevenue]);

  // Bất kỳ vòi nào bị giảm chỉ số
  const hasInputErrors = useMemo(() => {
    return baseNozzleList.some((nz) => nz.isElecDecreased || nz.isMechDecreased);
  }, [baseNozzleList]);

  // Phân tích sản lượng theo từng mặt hàng chuẩn
  const fuelBreakdown = useMemo(() => {
    const map = {};
    baseNozzleList.forEach((nz) => {
      const type = nz.fuel_type;
      if (!map[type]) {
        map[type] = {
          label: nz.fuel_label,
          type,
          liters: 0,
          amount: 0,
          badgeColor: STANDARD_FUELS[type]?.badge_color || 'bg-slate-100 text-slate-800',
        };
      }
      map[type].liters += nz.sold_liters;
      map[type].amount += nz.amount;
    });
    return Object.values(map);
  }, [baseNozzleList]);

  // Tự động điền phần còn lại vào Tiền mặt (Tổng doanh thu - QR - POS - B2B)
  const handleSmartAutoFillCash = () => {
    const nonCash =
      Number(channels.qr_transfer || 0) +
      Number(channels.pos_card || 0) +
      Number(channels.b2b_credit || 0);
    const remaining = Math.max(0, totalFuelRevenue - nonCash);
    setChannels((prev) => ({
      ...prev,
      cash_collected: remaining,
    }));
  };

  // Xử lý nén ảnh đồng hồ vòi bơm trong RAM (KHÔNG gán blob: vào nozzleInputs / payload / localStorage)
  const handlePhotoCapture = async (nozzleKey, file) => {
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
      const key = String(nozzleKey);
      const previewUrl = URL.createObjectURL(preparedFile);
      setPendingPhotoFiles((prev) => ({ ...prev, [key]: preparedFile }));
      setPhotoPreviewUrls((prev) => {
        if (prev[key]) URL.revokeObjectURL(prev[key]);
        return { ...prev, [key]: previewUrl };
      });
    } catch (err) {
      console.warn('Lỗi nén ảnh vòi bơm:', err);
    }
  };

  // Xác nhận & Gửi chốt ca
  const handleSubmitShift = async () => {
    if (hasInputErrors) {
      setSubmitError('Có vòi bơm chỉ số cuối nhỏ hơn chỉ số đầu! Vui lòng kiểm tra lại trước khi gửi.');
      setCurrentStep(1);
      return;
    }

    if (Math.abs(revenueDiscrepancy) > shiftRoundingTolerance) {
      setSubmitError(`Chênh lệch thu tiền ca (${Math.abs(revenueDiscrepancy).toLocaleString('vi-VN')} đ) vượt mức làm tròn cho phép ${shiftRoundingTolerance.toLocaleString('vi-VN')} đ! Vui lòng đối chiếu lại 4 kênh thu.`);
      setCurrentStep(2);
      return;
    }

    setIsSubmitting(true);
    setSubmitError('');

    try {
      const targetStation = stations.find((s) => sameStationId(s.id, stationId)) || {
        id: stationId,
        station_code: userProfile?.station_code || '',
        station_name: userProfile?.station_name || 'Cửa hàng xăng dầu',
      };

      const payload = {
        station_id: stationId,
        station_code: targetStation.station_code || targetStation.code || '',
        station_name: targetStation.station_name || targetStation.name,
        seller_name: userProfile?.full_name || 'Cửa hàng trưởng',
        shift_date: shiftDate,
        shift_type: isPriceChangeCut ? 'CHOT_DOI_GIA_15H' : shiftType,
        shift_time_label: isPriceChangeCut ? 'Chốt Cắt Ca Đổi Giá (15:00)' : SHIFT_LABELS[shiftType] || shiftType,
        is_price_change_shift: isPriceChangeCut || shiftType === 'CHOT_DOI_GIA_15H',
        opening_cash_balance: 43071300,
        customer_bank_transfer: Number(channels.qr_transfer || 0),
        pos_card_collected: Number(channels.pos_card || 0),
        credit_sales_amount: Number(channels.b2b_credit || 0),
        bank_deposited: Number(channels.bank_deposited || 0),
        nozzle_readings: baseNozzleList.map((nz) => ({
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
          locked_unit_price: nz.unit_price,
        })),
        nozzle_photo_files: pendingPhotoFiles,
        lube_sales: [],
        shift_credit_items: Number(channels.b2b_credit || 0) > 0 ? [
          {
            customer_id: 1,
            vehicle_plate: '51C-815.02',
            fuel_type: 'DO_005S',
            amount: Number(channels.b2b_credit || 0),
          }
        ] : [],
        note: `Chốt qua Mobile Field Wizard lúc ${new Date().toLocaleTimeString('vi-VN')}`,
      };
      payload.idempotency_key = ensureShiftIdempotencyKey(payload);
      const { nozzle_photo_files: _omitOfflineFiles, ...offlineSafePayload } = payload;

      const isBrowserOffline =
        typeof navigator !== 'undefined' && navigator.onLine === false;

      if (isBrowserOffline) {
        const { pendingCount } = await enqueueOfflineShift(offlineSafePayload);
        setPendingOfflineCount(pendingCount);
        try {
          localStorage.removeItem(draftStorageKey);
        } catch (e) {
          console.warn(e);
        }
        clearPendingMobilePhotos();
        setSubmitSuccessMsg(
          `✓ Đã lưu ca M16 vào hàng đợi Offline (${pendingCount} ca). Hệ thống sẽ tự đồng bộ khi có mạng!`
        );
        return;
      }

      try {
        const newShift = await createShiftLog(payload);
        if (newShift?.error || newShift?.blocked) {
          setSubmitError(String(newShift.message || 'Không thể lưu chốt ca M16.'));
          return;
        }

        // Xóa sạch nháp & ảnh RAM ngay khi submit_shift_m16_rpc thành công
        try {
          localStorage.removeItem(draftStorageKey);
        } catch (e) {
          console.warn(e);
        }
        clearPendingMobilePhotos();
        setIsDraftRestored(false);

        setSubmitSuccessMsg(
          `✓ Đã chốt ca thành công! Mã ca #${newShift.shift_code || newShift.id || 'M16'} • Doanh thu: ${Number(newShift.egas_revenue || totalFuelRevenue).toLocaleString('vi-VN')} ₫`
        );

        if (onShiftCompleted) {
          onShiftCompleted(newShift);
        }
      } catch (networkOrServerErr) {
        const msg = String(networkOrServerErr?.message || '').toLowerCase();
        const looksLikeConnectionError =
          msg.includes('fetch') ||
          msg.includes('network') ||
          msg.includes('offline') ||
          msg.includes('timeout') ||
          msg.includes('connect');
        if (looksLikeConnectionError) {
          const { pendingCount } = await enqueueOfflineShift(offlineSafePayload);
          setPendingOfflineCount(pendingCount);
          setSubmitSuccessMsg(
            `✓ Mất kết nối tạm thời — Đã lưu ca vào hàng đợi Offline (${pendingCount} ca) với mã chống trùng.`
          );
        } else {
          throw networkOrServerErr;
        }
      }
    } catch (err) {
      setSubmitError(err?.message || 'Có lỗi xảy ra khi lưu ca làm việc.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const formatVND = (num) => Number(num || 0).toLocaleString('vi-VN');
  const formatDecimal = (num) =>
    Number(num || 0).toLocaleString('vi-VN', { minimumFractionDigits: 0, maximumFractionDigits: 3 });

  return (
    <div className="space-y-4">
      {/* =========================================================================
          THANH THÔNG BÁO BẢN NHÁP (DRAFT RESTORED)
          ========================================================================= */}
      {isDraftRestored && (
        <div className="p-3 bg-teal-50/90 border border-teal-200 text-teal-900 rounded-[var(--radius-lg)] text-xs flex items-center justify-between animate-fadeIn">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-teal-500"></span>
            <span className="font-semibold">Đã tự động khôi phục số liệu bản nháp đang nhập dở.</span>
          </div>
          <button
            type="button"
            onClick={handleClearDraft}
            className="px-2.5 py-1 bg-white border border-teal-200 text-teal-800 rounded-lg font-bold hover:bg-teal-100 transition-colors cursor-pointer text-[11px]"
          >
            Xóa nháp
          </button>
        </div>
      )}

      {/* =========================================================================
          THANH TIẾN ĐỘ 3 BƯỚC THÔNG MINH
          ========================================================================= */}
      <div className="bg-white rounded-[var(--radius-lg)] border border-slate-200/80 p-2">
        <div className="grid grid-cols-3 gap-1.5 text-center">
          <button
            type="button"
            onClick={() => setCurrentStep(1)}
            className={`min-h-[44px] py-2 px-1 rounded-[var(--radius-md)] text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              currentStep === 1
                ? 'bg-teal-600 text-white'
                : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
          >
            <span className="w-5 h-5 rounded-full flex items-center justify-center bg-white/20 text-[11px]">1</span>
            <span>Số vòi</span>
            <span className="hidden sm:inline text-[11px] opacity-80">({filledCount}/{baseNozzleList.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setCurrentStep(2)}
            className={`min-h-[44px] py-2 px-1 rounded-[var(--radius-md)] text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              currentStep === 2
                ? 'bg-teal-600 text-white'
                : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
          >
            <span className="w-5 h-5 rounded-full flex items-center justify-center bg-white/20 text-[11px]">2</span>
            <span>Thu tiền</span>
            {revenueDiscrepancy === 0 && totalFuelRevenue > 0 && (
              <i className="ph ph-check-circle text-xs text-emerald-300"></i>
            )}
          </button>

          <button
            type="button"
            onClick={() => setCurrentStep(3)}
            className={`min-h-[44px] py-2 px-1 rounded-[var(--radius-md)] text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              currentStep === 3
                ? 'bg-teal-600 text-white'
                : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
          >
            <span className="w-5 h-5 rounded-full flex items-center justify-center bg-white/20 text-[11px]">3</span>
            <span>Xác nhận</span>
          </button>
        </div>

        {/* Cụm chọn nhanh ngày/ca và Cắt ca đổi giá 15h Thứ Năm */}
        <div className="mt-2.5 pt-2 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          <div>
            <label className="block text-[11px] font-bold text-slate-500  mb-0.5">Trạm</label>
            <select
              value={stationId}
              disabled={allowedStations.length <= 1 && ['STATION_MGR', 'SALES'].includes(String(userProfile?.role_code || '').toUpperCase())}
              onChange={(e) => setStationId(e.target.value || '')}
              className="w-full min-h-[38px] px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold text-slate-800 focus:bg-white"
            >
              {allowedStations.length === 0 ? (
                <option value="">Chưa được phân quyền trạm</option>
              ) : (
                allowedStations.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.station_code}
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-500  mb-0.5">Ngày ca</label>
            <input
              type="date"
              value={shiftDate}
              onChange={(e) => setShiftDate(e.target.value)}
              className="w-full min-h-[38px] px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold text-slate-800 focus:bg-white"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-500  mb-0.5">Ca trực</label>
            <select
              value={shiftType}
              onChange={(e) => setShiftType(e.target.value)}
              className="w-full min-h-[38px] px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold text-slate-800 focus:bg-white"
            >
              {Object.entries(SHIFT_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col justify-end">
            <button
              type="button"
              onClick={() => setIsPriceChangeCut((prev) => !prev)}
              className={`min-h-[38px] px-2.5 py-1 rounded-lg text-[11px] font-bold border flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                isPriceChangeCut
                  ? 'bg-amber-500 text-white border-amber-600'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <i className="ph ph-scissors text-xs"></i>
              <span>{isPriceChangeCut ? 'Ca cắt 15h (Giá mới)' : 'Đổi giá 15h?'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Banner hàng đợi Offline M16 */}
      {pendingOfflineCount > 0 && (
        <div className="p-3.5 bg-amber-50 border border-amber-300 text-amber-950 rounded-[var(--radius-lg)] text-xs font-bold flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <i className="ph ph-cloud-slash text-amber-600 text-lg shrink-0"></i>
            <span>Chờ đồng bộ khi có mạng ({pendingOfflineCount} ca)</span>
          </div>
          <button
            type="button"
            disabled={isSyncingOffline}
            onClick={handleManualOfflineSync}
            className="px-3 py-1.5 rounded-[var(--radius-md)] bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-[11px] font-bold shrink-0 cursor-pointer"
          >
            {isSyncingOffline ? 'Đang gửi...' : 'Đồng bộ ngay'}
          </button>
        </div>
      )}

      {/* Thông báo thành công hoặc lỗi */}
      {submitSuccessMsg && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-[var(--radius-lg)] text-xs font-bold flex items-center justify-between">
          <div className="flex items-center gap-2">
            <i className="ph ph-check-circle text-emerald-600 text-lg"></i>
            <span>{submitSuccessMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setSubmitSuccessMsg('')}
            className="text-emerald-700 hover:text-emerald-900 p-1"
          >
            ✕
          </button>
        </div>
      )}

      {submitError && (
        <div className="p-4 bg-rose-50 border border-rose-200 text-rose-900 rounded-[var(--radius-lg)] text-xs font-bold flex items-center justify-between">
          <div className="flex items-center gap-2">
            <i className="ph ph-warning-circle text-rose-600 text-lg"></i>
            <span>{submitError}</span>
          </div>
          <button
            type="button"
            onClick={() => setSubmitError('')}
            className="text-rose-700 hover:text-rose-900 p-1"
          >
            ✕
          </button>
        </div>
      )}

      {/* =========================================================================
          BƯỚC 1: NHẬP CHỈ SỐ VÒI BƠM (CARD-PER-NOZZLE CHỐNG GÕ NHẦM)
          ========================================================================= */}
      {currentStep === 1 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <span className="text-xs font-bold text-slate-600  tracking-wide">
              Nhập chỉ số ({filledCount}/{baseNozzleList.length} vòi đã điền)
            </span>
            <span className="text-xs font-bold text-teal-800 bg-teal-50 px-2.5 py-0.5 rounded-[var(--radius-sm)] border border-teal-200">
              Tổng bán: {formatDecimal(totalFuelLiters)} Lít
            </span>
          </div>

          <div className="space-y-3">
            {baseNozzleList.length === 0 ? (
              <div className="bg-white rounded-[var(--radius-lg)] p-6 border border-dashed border-amber-300 text-center space-y-2.5">
                <i className="ph ph-gas-pump text-3xl text-amber-500"></i>
                <p className="text-sm font-bold text-slate-800">
                  Trạm chưa khai báo trụ/vòi bơm trong Cơ sở dữ liệu
                </p>
                <p className="text-xs text-slate-500">
                  Vui lòng vào phân hệ <b>Cài đặt → Trạm xăng & Trụ bơm</b> để khai báo sơ đồ vòi bơm gắn với bồn chứa trước khi chốt ca M16.
                </p>
                {typeof setActiveTab === 'function' && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('settings')}
                    className="px-4 py-2 bg-[var(--teal)] text-white rounded-lg text-xs font-semibold cursor-pointer"
                  >
                    Đi tới Cài đặt Trạm & Trụ bơm
                  </button>
                )}
              </div>
            ) : (
            baseNozzleList.map((nz) => (
              <div
                key={nz.nozzle_no}
                className={`bg-white rounded-[var(--radius-lg)] p-4 border transition-all space-y-3 ${
                  nz.isElecDecreased || nz.isMechDecreased
                    ? 'border-2 border-rose-400 bg-rose-50/20'
                    : nz.isExcessVolume || nz.isMechElecDiffLarge
                    ? 'border-2 border-amber-400 bg-amber-50/20'
                    : 'border-slate-200/90'
                }`}
              >
                {/* Header thẻ vòi */}
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-8 h-8 rounded-[var(--radius-md)] bg-slate-100 flex items-center justify-center font-black text-slate-800 text-xs font-mono">
                      V{nz.nozzle_no}
                    </span>
                    <div>
                      <h4 className="text-xs font-bold text-slate-900">
                        {nz.fuel_label}
                      </h4>
                      <span className="text-[11px] text-slate-400 font-medium">Trụ {nz.pump_no}</span>
                    </div>
                  </div>

                  <span
                    className={`px-2.5 py-1 rounded-[var(--radius-sm)] text-[11px] font-bold border ${
                      nz.is_internal
                        ? 'bg-amber-50 text-amber-800 border-amber-200'
                        : STANDARD_FUELS[nz.fuel_type]?.badge_color || 'bg-teal-50 text-teal-800 border-teal-200'
                    }`}
                  >
                    {nz.is_internal ? 'Nội bộ (0 ₫)' : `${formatVND(nz.unit_price)} ₫/L`}
                  </span>
                </div>

                {/* 2 Ô nhập số chữ to: Số cơ cuối & Số điện tử cuối */}
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      Số cơ cuối <span className="text-slate-400 font-normal">(Đầu: {formatDecimal(nz.mech_open, 0)})</span>
                    </label>
                    <input
                      type="number"
                      step="any"
                      inputMode="decimal"
                      value={nz.mech_close || ''}
                      placeholder={String(nz.mech_open)}
                      onChange={(e) => {
                        const val = e.target.value;
                        setNozzleInputs((prev) => ({
                          ...prev,
                          [nz.nozzle_no]: {
                            ...(prev[nz.nozzle_no] || {}),
                            mech_close: val,
                          },
                        }));
                      }}
                      className={`w-full min-h-[48px] px-3 py-2 bg-slate-50 border rounded-[var(--radius-md)] text-lg font-bold text-slate-800 text-right focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500 tabular-nums ${
                        nz.isMechDecreased ? 'border-rose-400 text-rose-700 bg-rose-50' : 'border-slate-300'
                      }`}
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-teal-800 mb-1">
                      Số điện tử cuối <span className="text-teal-600/70 font-normal">(Đầu: {formatDecimal(nz.elec_open, 3)})</span>
                    </label>
                    <input
                      type="number"
                      step="any"
                      inputMode="decimal"
                      value={nz.elec_close || ''}
                      placeholder={String(nz.elec_open)}
                      onChange={(e) => {
                        const val = e.target.value;
                        setNozzleInputs((prev) => ({
                          ...prev,
                          [nz.nozzle_no]: {
                            ...(prev[nz.nozzle_no] || {}),
                            elec_close: val,
                          },
                        }));
                      }}
                      className={`w-full min-h-[48px] px-3 py-2 bg-emerald-50/40 border rounded-[var(--radius-md)] text-lg font-black text-emerald-900 text-right focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 tabular-nums ${
                        nz.isElecDecreased ? 'border-rose-400 text-rose-700 bg-rose-50' : 'border-emerald-300'
                      }`}
                    />
                  </div>
                </div>

                {/* Cảnh báo gõ nhầm cực nhạy */}
                {(nz.isElecDecreased || nz.isMechDecreased) && (
                  <div className="p-2 bg-rose-100/80 border border-rose-300 rounded-[var(--radius-md)] text-rose-800 text-xs font-bold flex items-center gap-1.5">
                    <i className="ph ph-warning-circle text-rose-600 text-sm"></i>
                    <span>Số cuối nhỏ hơn số đầu! Vui lòng kiểm tra lại.</span>
                  </div>
                )}

                {nz.isExcessVolume && (
                  <div className="p-2 bg-amber-100/80 border border-amber-300 rounded-[var(--radius-md)] text-amber-900 text-xs font-bold flex items-center gap-1.5">
                    <i className="ph ph-warning text-amber-600 text-sm"></i>
                    <span>Sản lượng &gt; 10.000 L/ca: Kiểm tra lại xem có gõ dư số 0 không?</span>
                  </div>
                )}

                {nz.isMechElecDiffLarge && (
                  <div className="p-2 bg-amber-100/80 border border-amber-300 rounded-[var(--radius-md)] text-amber-900 text-xs font-bold flex items-center gap-1.5">
                    <i className="ph ph-warning text-amber-600 text-sm"></i>
                    <span>Lệch Cơ – Điện tử &gt; 5 L: Kiểm tra lại xem có gõ dư số 0 không?</span>
                  </div>
                )}

                {/* Nút gạt mở mục ít dùng: CPNB & Bơm kiểm định */}
                <div className="pt-1 border-t border-slate-100">
                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedAdvanced((prev) => ({
                          ...prev,
                          [nz.nozzle_no]: !prev[nz.nozzle_no],
                        }))
                      }
                      className="text-[11px] font-bold text-slate-500 hover:text-teal-700 flex items-center gap-1 cursor-pointer"
                    >
                      <i
                        className={`ph ${
                          expandedAdvanced[nz.nozzle_no] ? 'ph-caret-up' : 'ph-caret-down'
                        } text-xs`}
                      ></i>
                      <span>Có CPNB / Bơm kiểm định hoàn bồn?</span>
                      {(nz.calibration_return_liters > 0 || nz.internal_liters > 0) && (
                        <span className="w-2 h-2 rounded-full bg-[var(--teal)]"></span>
                      )}
                    </button>

                    <div className="text-right">
                      <span className="text-[11px] text-slate-400 block font-bold">Thực bán</span>
                      <b className="text-teal-900 text-sm font-extrabold tabular-nums">
                        {formatDecimal(nz.sold_liters)} L
                      </b>
                    </div>
                  </div>

                  {expandedAdvanced[nz.nozzle_no] && (
                    <div className="mt-2.5 p-2.5 bg-[var(--teal-soft)] rounded-[var(--radius-md)] border border-[var(--teal)]/30 space-y-2 text-xs">
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[11px] font-bold text-[var(--teal)]  mb-0.5">
                            Kiểm định hoàn bồn (L)
                          </label>
                          <input
                            type="number"
                            step="0.1"
                            min="0"
                            placeholder="0"
                            value={nz.calibration_return_liters || ''}
                            onChange={(e) => {
                              const val = e.target.value;
                              setNozzleInputs((prev) => ({
                                ...prev,
                                [nz.nozzle_no]: {
                                  ...(prev[nz.nozzle_no] || {}),
                                  calibration_return_liters: val,
                                },
                              }));
                            }}
                            className="w-full min-h-[38px] px-2 py-1 bg-white border border-[var(--teal)]/30 rounded-lg text-xs font-bold text-[var(--teal)] text-right tabular-nums focus:outline-none"
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold text-[var(--teal)]  mb-0.5">
                            Số BB / Bình chuẩn
                          </label>
                          <input
                            type="text"
                            placeholder="BB kiểm định 20L..."
                            value={nz.calibration_note || ''}
                            onChange={(e) => {
                              const val = e.target.value;
                              setNozzleInputs((prev) => ({
                                ...prev,
                                [nz.nozzle_no]: {
                                  ...(prev[nz.nozzle_no] || {}),
                                  calibration_note: val,
                                },
                              }));
                            }}
                            className="w-full min-h-[38px] px-2 py-1 bg-white border border-[var(--teal)]/30 rounded-lg text-xs text-slate-700 focus:outline-none"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Thành tiền & Chụp ảnh đồng hồ */}
                <div className="flex items-center justify-between pt-1 text-xs">
                  <div>
                    <span className="text-[11px] text-slate-400 font-bold block">Thành tiền</span>
                    <b className="text-slate-900 text-base font-extrabold tabular-nums">
                      {formatVND(nz.amount)} ₫
                    </b>
                  </div>

                  <label className="min-h-[42px] px-3 py-1.5 bg-slate-50 hover:bg-slate-100 border border-slate-300 rounded-[var(--radius-md)] text-xs font-bold text-slate-700 flex items-center gap-1.5 cursor-pointer">
                    <i className="ph ph-camera text-teal-600 text-sm"></i>
                    <span>{nz.has_pending_photo ? 'Đã chụp ✓' : 'Chụp ảnh'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      className="hidden"
                      onChange={(e) => handlePhotoCapture(nz.nozzle_id || nz.id || nz.nozzle_no, e.target.files?.[0])}
                    />
                  </label>
                </div>
              </div>
            )))}
          </div>

          {/* Nút chuyển sang Bước 2 */}
          <div className="pt-2">
            <button
              type="button"
              disabled={hasInputErrors}
              onClick={() => setCurrentStep(2)}
              className="w-full min-h-[50px] bg-teal-600 hover:bg-teal-700 disabled:bg-slate-300 text-white rounded-[var(--radius-lg)] text-sm font-bold flex items-center justify-center gap-2 transition-all cursor-pointer"
            >
              <span>Tiếp tục: Nhập 4 Kênh Thu Tiền</span>
              <i className="ph ph-arrow-right text-base"></i>
            </button>
          </div>
        </div>
      )}

      {/* =========================================================================
          BƯỚC 2: NHẬP 4 KÊNH THU TIỀN (GIẢM 90% TÍNH NHẨM)
          ========================================================================= */}
      {currentStep === 2 && (
        <div className="space-y-3">
          {/* Header tổng doanh thu */}
          <div className="bg-[var(--surface-muted)] text-white p-4 rounded-[var(--radius-lg)] space-y-1">
            <span className="text-[11px] font-bold text-teal-200  tracking-wide">
              Tổng doanh thu vòi bán
            </span>
            <div className="flex items-baseline justify-between">
              <span className="text-2xl font-black tabular-nums tracking-tight">
                {formatVND(totalFuelRevenue)} ₫
              </span>
              <span className="text-xs text-teal-100 font-semibold">
                {formatDecimal(totalFuelLiters)} Lít
              </span>
            </div>
          </div>

          {/* 4 Ô nhập tiền lớn */}
          <div className="bg-white rounded-[var(--radius-lg)] border border-slate-200/90 p-4 space-y-3.5">
            <h3 className="text-xs font-bold text-slate-800  tracking-wide flex items-center gap-1.5">
              <i className="ph ph-wallet text-teal-600 text-sm"></i>
              4 Kênh Thu Tiền Bán Lẻ
            </h3>

            {/* Kênh 1: QR Chuyển khoản (1121) */}
            <div>
              <label className="block text-xs font-bold text-teal-800  mb-1">
                1. Chuyển khoản QR (1121)
              </label>
              <CurrencyInput
                emptyWhenZero
                value={channels.qr_transfer || 0}
                placeholder="0"
                onChange={(val) =>
                  setChannels((p) => ({ ...p, qr_transfer: val }))
                }
                className="w-full min-h-[48px] px-3 py-2 bg-teal-50/40 border border-teal-300 rounded-[var(--radius-md)] text-lg font-bold text-teal-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </div>

            {/* Kênh 2: POS Quẹt thẻ (131-POS) */}
            <div>
              <label className="block text-xs font-bold text-[var(--teal)]  mb-1">
                2. Quẹt thẻ POS (131-POS)
              </label>
              <CurrencyInput
                emptyWhenZero
                value={channels.pos_card || 0}
                placeholder="0"
                onChange={(val) =>
                  setChannels((p) => ({ ...p, pos_card: val }))
                }
                className="w-full min-h-[48px] px-3 py-2 bg-[var(--teal-soft)] border border-[var(--teal)]/30 rounded-[var(--radius-md)] text-lg font-bold text-[var(--teal)] focus:bg-white focus:outline-none focus:ring-2 focus:border-[var(--teal)]"
              />
            </div>

            {/* Kênh 3: B2B Bán chịu Công nợ (131) */}
            <div>
              <label className="block text-xs font-bold text-purple-800  mb-1">
                3. Khách nợ B2B (131)
              </label>
              <CurrencyInput
                emptyWhenZero
                value={channels.b2b_credit || 0}
                placeholder="0"
                onChange={(val) =>
                  setChannels((p) => ({ ...p, b2b_credit: val }))
                }
                className="w-full min-h-[48px] px-3 py-2 bg-purple-50/40 border border-purple-300 rounded-[var(--radius-md)] text-lg font-bold text-purple-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-purple-500"
              />
            </div>

            {/* Kênh 4: Tiền mặt vào két (1111) kèm Nút Tự Điền Thông Minh */}
            <div className="pt-1 border-t border-slate-100">
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-bold text-slate-800 ">
                  4. Tiền mặt vào két (1111)
                </label>
                <button
                  type="button"
                  onClick={handleSmartAutoFillCash}
                  className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer transition-colors"
                  title="Tự động tính Tổng doanh thu trừ QR, POS, B2B để khớp két"
                >
                  <i className="ph ph-magic-wand text-xs text-amber-600"></i>
                  <span>Tự điền phần còn lại vào Tiền mặt</span>
                </button>
              </div>

              <CurrencyInput
                emptyWhenZero
                value={channels.cash_collected || 0}
                placeholder="0"
                onChange={(val) =>
                  setChannels((p) => ({ ...p, cash_collected: val }))
                }
                className="w-full min-h-[48px] px-3 py-2 bg-slate-50 border border-slate-300 rounded-[var(--radius-md)] text-xl font-black text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>
          </div>

          {/* Thanh cân đối trực quan */}
          <div
            className={`p-3.5 rounded-[var(--radius-lg)] border text-xs font-bold flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
              revenueDiscrepancy === 0
                ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                : Math.abs(revenueDiscrepancy) <= shiftRoundingTolerance
                ? 'bg-emerald-50/80 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-300 text-rose-900'
            }`}
          >
            <div className="flex items-center gap-2">
              <i
                className={`ph ${
                  Math.abs(revenueDiscrepancy) <= shiftRoundingTolerance
                    ? 'ph-check-circle text-emerald-600'
                    : 'ph-warning-circle text-rose-600'
                } text-lg`}
              ></i>
              <span>
                {revenueDiscrepancy === 0
                  ? '✓ Cân bằng hoàn hảo: Tiền thu khớp 100% Doanh thu'
                  : Math.abs(revenueDiscrepancy) <= shiftRoundingTolerance
                  ? `Khớp (Lệch làm tròn ${revenueDiscrepancy > 0 ? '+' : ''}${formatVND(revenueDiscrepancy)} ₫)`
                  : `Đang lệch: ${revenueDiscrepancy > 0 ? '+' : ''}${formatVND(revenueDiscrepancy)} ₫ (Vượt ngưỡng ${formatVND(shiftRoundingTolerance)} ₫)`}
              </span>
            </div>

            <div className="text-right text-[11px] font-semibold opacity-90">
              Tổng thu: <b>{formatVND(totalCollected)} ₫</b> / DT: <b>{formatVND(totalFuelRevenue)} ₫</b>
            </div>
          </div>

          {/* Nút điều hướng */}
          <div className="flex items-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCurrentStep(1)}
              className="flex-1 min-h-[48px] bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-[var(--radius-lg)] text-xs font-bold transition-all cursor-pointer"
            >
              ← Quay lại Số vòi
            </button>
            <button
              type="button"
              onClick={() => setCurrentStep(3)}
              className="flex-2 min-h-[48px] bg-teal-600 hover:bg-teal-700 text-white rounded-[var(--radius-lg)] text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5"
            >
              <span>Xem tóm tắt & Chốt ca</span>
              <i className="ph ph-arrow-right text-sm"></i>
            </button>
          </div>
        </div>
      )}

      {/* =========================================================================
          BƯỚC 3: TÓM TẮT & CHỐT CA M16
          ========================================================================= */}
      {currentStep === 3 && (
        <div className="space-y-3">
          <div className="bg-white rounded-[var(--radius-lg)] border border-slate-200/90 p-4 space-y-3">
            <h3 className="text-xs font-bold text-slate-800  tracking-wide flex items-center gap-1.5">
              <i className="ph ph-file-text text-teal-600 text-sm"></i>
              Bảng Tóm Tắt Sản Lượng Ca Bán Hàng
            </h3>

            {/* Phân rã theo 4 mặt hàng */}
            <div className="divide-y divide-slate-100">
              {fuelBreakdown.map((item) => (
                <div key={item.type} className="py-2.5 flex items-center justify-between text-xs">
                  <div>
                    <span className="font-bold text-slate-800 block">{item.label}</span>
                    <span className="text-[11px] text-slate-400">
                      Sản lượng: <b>{formatDecimal(item.liters)} Lít</b>
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="font-black text-slate-900 tabular-nums block text-sm">
                      {formatVND(item.amount)} ₫
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* Tổng cộng */}
            <div className="pt-2 border-t-2 border-slate-200 flex items-center justify-between">
              <span className="text-xs font-bold text-slate-700 ">Tổng Doanh Thu</span>
              <span className="text-base font-black text-teal-900 tabular-nums">
                {formatVND(totalFuelRevenue)} ₫
              </span>
            </div>
          </div>

          {/* Tóm tắt 4 Kênh Thu */}
          <div className="bg-white rounded-[var(--radius-lg)] border border-slate-200/90 p-4 space-y-2 text-xs">
            <h4 className="text-xs font-bold text-slate-800  tracking-wide">
              Cơ Cấu Thu Tiền
            </h4>
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div className="p-2 bg-slate-50 rounded-[var(--radius-md)]">
                <span className="text-slate-500 block">Tiền mặt két:</span>
                <b className="text-slate-900 text-xs tabular-nums">{formatVND(channels.cash_collected)} ₫</b>
              </div>
              <div className="p-2 bg-teal-50 rounded-[var(--radius-md)]">
                <span className="text-teal-700 block">Chuyển khoản QR:</span>
                <b className="text-teal-900 text-xs tabular-nums">{formatVND(channels.qr_transfer)} ₫</b>
              </div>
              <div className="p-2 bg-[var(--teal-soft)] rounded-[var(--radius-md)]">
                <span className="text-[var(--teal)] block">Thẻ POS:</span>
                <b className="text-[var(--teal)] text-xs tabular-nums">{formatVND(channels.pos_card)} ₫</b>
              </div>
              <div className="p-2 bg-purple-50 rounded-[var(--radius-md)]">
                <span className="text-purple-700 block">Khách nợ B2B:</span>
                <b className="text-purple-900 text-xs tabular-nums">{formatVND(channels.b2b_credit)} ₫</b>
              </div>
            </div>
          </div>

          {/* Nút hành động chốt ca cỡ lớn */}
          <div className="pt-2 space-y-2">
            <button
              type="button"
              disabled={isSubmitting || hasInputErrors}
              onClick={handleSubmitShift}
              className="w-full min-h-[52px] bg-[var(--teal)] hover:bg-[#0B474D] disabled:bg-slate-300 text-white rounded-md text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <i className="ph ph-spinner animate-spin text-lg"></i>
                  <span>Đang lưu ca & Gửi văn phòng...</span>
                </>
              ) : (
                <>
                  <i className="ph ph-check text-xl"></i>
                  <span>Xác nhận & Gửi chốt ca</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setCurrentStep(2)}
              className="w-full min-h-[44px] bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-[var(--radius-lg)] text-xs font-bold transition-all cursor-pointer"
            >
              ← Xem lại Kênh thu tiền
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
