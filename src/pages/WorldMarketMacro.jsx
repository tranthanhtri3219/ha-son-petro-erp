import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { isSupabaseMode } from '../utils/dataMode';
import {
  DEFAULT_TICKERS,
  normalizeTickers,
  formatMarketTimeHHMM,
  isMarketSnapshotStale,
} from '../utils/marketIntelNormalizer';
import { canWriteMarketSnapshots } from '../services/marketSnapshotService';
import {
  getNextThursday15hCountdown,
  computeTankBurnMetrics,
  predictSupplierDiscount,
  evaluateImportDecision,
  parseSupplierQuoteText,
  analyzeGcsInverseSignal,
  resolveGcsRetailPrices,
  normalizeGcsMarketState,
  computeEffectiveGcsState,
} from '../utils/fuelTradingEngine.js';
import { matchFuelItem, STANDARD_FUELS } from '../utils/fuelMatcher.js';
import { parseGcsImage, SAMPLE_GCS_BULLETIN_1711 } from '../utils/gcsImageParser.js';
import {
  getTodayVN,
  resolveEffectiveGcsPeriodDate,
  isMopsBaseOutdated,
} from '../utils/vnDate';
import { Badge, Button, DataTableShell } from '../components/ui/IndustrialUI';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  CartesianGrid,
  ReferenceLine,
} from 'recharts';

// Helper định dạng tiền VND & số lượng
const formatNumber = (num, decimals = 0) => {
  if (num === null || num === undefined || isNaN(num)) return '0';
  return Number(num).toLocaleString('vi-VN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
};

const formatVND = (num) => `${formatNumber(Math.round(num || 0))} ₫`;

const formatDateShort = (dateStr) => {
  if (!dateStr) return '';
  const parts = String(dateStr).split('-');
  if (parts.length === 3) return `${parts[2]}/${parts[1]}`;
  return dateStr;
};

export default function WorldMarketMacro({ setActiveTab }) {
  const { userProfile } = useAuth();
  const {
    systemConfig,
    stations = [],
    shiftLogs = [],
    tankDeliveries = [],
    tankLogs = [],
    supplierDiscountLogs = [],
    addSupplierDiscountLog,
    marketIntelCache,
    isMarketSnapshotsHydrated = true,
    refreshMarketSnapshots,
    fetchMarketIntelRealtime,
    saveWhatIfDeltaP,
    setMarketFreightMode,
    updateDepotFreight,
    requests = [],
    gcsBulletins = [],
    latestGcsBulletin,
    addGcsBulletin,
    updateLatestGcsBulletin,
    gcsMarketState,
    saveGcsMarketState,
    currentRetailPrices,
  } = useData();

  const canSyncMarketSnapshots = canWriteMarketSnapshots(userProfile);

  // Dữ liệu GCS gốc từ bảng tin đã lưu (ở chế độ Supabase chỉ dùng gcsMarketState đã hydrate từ DB, không để localStorage lấn át)
  const rawBaseBulletin = isSupabaseMode()
    ? SAMPLE_GCS_BULLETIN_1711
    : (latestGcsBulletin || gcsBulletins?.[0] || SAMPLE_GCS_BULLETIN_1711);
  const normalizedGcsState = useMemo(
    () => normalizeGcsMarketState(gcsMarketState, rawBaseBulletin),
    [gcsMarketState, rawBaseBulletin]
  );

  // 1. Đồng hồ đếm ngược Real-time tới 15h00 Thứ Năm (ticking 1 giây/lần)
  const [countdown, setCountdown] = useState(() => getNextThursday15hCountdown());

  useEffect(() => {
    const timer = setInterval(() => {
      setCountdown(getNextThursday15hCountdown());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // 2. Chế độ cước vận chuyển (NORMAL: 110-170đ | PEAK: 180-250đ)
  const freightMode = marketIntelCache?.freightMode || 'NORMAL';

  // 3. Bộ lọc trạm xăng
  const [selectedStationFilter, setSelectedStationFilter] = useState('ALL');

  // 4. State mô phỏng What-If Delta P cục bộ
  const [localDeltaPOverrides, setLocalDeltaPOverrides] = useState({});

  // 5. State inline Cước VC tùy chỉnh từng bồn
  const [inlineFreights, setInlineFreights] = useState({});

  // 6. State Form dán tin nhắn Zalo 1-chạm
  const [zaloText, setZaloText] = useState('');
  const [parsedQuoteForm, setParsedQuoteForm] = useState({
    supplier_name: 'Saigon Petro (SP)',
    depot_name: 'Kho Cát Lái',
    freight_fee: 120,
    discounts: {
      RON95_III: 1120,
      RON95_V: 1120,
      DO_005S: 1080,
      DO_0001S: 1150,
    },
    raw_message: '',
  });
  const [zaloParseBanner, setZaloParseBanner] = useState('');

  // 7. State tab biểu đồ xu hướng chiết khấu
  const [chartFuelTab, setChartFuelTab] = useState('RON95_III');

  // 8. State Modal Lập lệnh nhập hàng nhanh
  const [orderModalTank, setOrderModalTank] = useState(null);
  const [orderTruckVolume, setOrderTruckVolume] = useState(20000); // 10.000, 16.000, 20.000, FULL
  const [orderModalSuccess, setOrderModalSuccess] = useState('');

  // 9. State & khóa chống gọi trùng cho luồng Real-time (StrictMode safe)
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshBanner, setRefreshBanner] = useState('');
  const autoSyncLockRef = useRef(false);
  const bootstrappedCompanyRef = useRef(null);
  const gcsDebounceTimerRef = useRef(null);
  const lastFocusRefreshRef = useRef(0);
  const lastLocalInlineEditAtRef = useRef(0);
  const [inlineFplDrafts, setInlineFplDrafts] = useState({});
  const [inlineCkDrafts, setInlineCkDrafts] = useState({});

  // Khi có cập nhật Realtime từ máy khác (gcsMarketState.updatedAt đổi), làm sạch draft inline để UI phản ánh ngay số mới
  useEffect(() => {
    if (!gcsMarketState?.updatedAt) return;
    if (Date.now() - lastLocalInlineEditAtRef.current < 1500) return;
    setInlineFplDrafts({});
    setInlineCkDrafts({});
  }, [gcsMarketState?.updatedAt]);

  useEffect(() => {
    return () => {
      if (gcsDebounceTimerRef.current) clearTimeout(gcsDebounceTimerRef.current);
    };
  }, []);

  // 10. State cho Khối Bảng Giá Cơ Sở (GCS) & Modal OCR Vision (NOTE 1 + NOTE 2)
  const [isGcsModalOpen, setIsGcsModalOpen] = useState(false);
  const [gcsImagePreview, setGcsImagePreview] = useState(null);
  const [lastGcsImageSource, setLastGcsImageSource] = useState(null);
  const [isParsingGcsImage, setIsParsingGcsImage] = useState(false);
  const [gcsParseStatus, setGcsParseStatus] = useState('IDLE'); // 'IDLE' | 'SUCCESS' | 'ERROR'
  const [gcsParseMessage, setGcsParseMessage] = useState('');
  const [gcsFormState, setGcsFormState] = useState(SAMPLE_GCS_BULLETIN_1711);
  const [syncDo10ppm, setSyncDo10ppm] = useState(true);
  const [gcsToast, setGcsToast] = useState('');

  // Chuẩn hóa 4 thẻ Ticker qua deep-merge với DEFAULT_TICKERS (tuyệt đối không để bản tin GCS cũ ghi đè 4 thẻ giá)
  const activeTickers = useMemo(
    () => normalizeTickers(marketIntelCache?.tickers || DEFAULT_TICKERS),
    [marketIntelCache?.tickers]
  );

  // Tính toán trạng thái GCS hiệu lực (nối VCB Bán Live & Intraday MOPS Estimator)
  const activeGcs = useMemo(
    () => computeEffectiveGcsState({ gcsState: normalizedGcsState, activeTickers }),
    [normalizedGcsState, activeTickers]
  );

  // Kỳ điều hành Thứ Năm 15:00 động & cảnh báo MOPS gốc cũ (Asia/Ho_Chi_Minh)
  const effectiveGcsPeriodDate = useMemo(
    () => resolveEffectiveGcsPeriodDate(activeGcs?.forecast_thu_date),
    [activeGcs?.forecast_thu_date]
  );

  const mopsOutdatedInfo = useMemo(
    () => isMopsBaseOutdated(activeGcs?.bulletin_date),
    [activeGcs?.bulletin_date]
  );

  // Danh sách ma trận cước
  const depotFreightMatrix = useMemo(() => {
    return Array.isArray(systemConfig?.depotFreightMatrix) && systemConfig.depotFreightMatrix.length > 0
      ? systemConfig.depotFreightMatrix
      : [
          { id: 'cat-lai', depot_code: 'KHO_CAT_LAI', depot_name: 'Kho Cát Lái (Saigon Petro / PVOIL)', normal_freight: 120, peak_freight: 180 },
          { id: 'nha-be', depot_code: 'KHO_NHA_BE', depot_name: 'Tổng kho Nhà Bè (Petrolimex KV2 / Hoàng Gia)', normal_freight: 230, peak_freight: 250 },
          { id: 'phuoc-khanh', depot_code: 'KHO_PHUOC_KHANH', depot_name: 'Kho Phước Khánh', normal_freight: 160, peak_freight: 210 },
          { id: 'noi-bo', depot_code: 'KHO_NOI_BO', depot_name: 'Kho Nội bộ / Đội xe nhà', normal_freight: 110, peak_freight: 150 },
        ];
  }, [systemConfig]);

  // Danh sách bồn đang hoạt động
  const activeTanks = useMemo(() => {
    const list = Array.isArray(systemConfig?.tanks) ? systemConfig.tanks : [];
    return list.filter((t) => {
      if (t.is_active === false) return false;
      if (selectedStationFilter === 'ALL') return true;
      return t.station_id === selectedStationFilter || t.station_code === selectedStationFilter;
    });
  }, [systemConfig, selectedStationFilter]);

  // Tính toán chỉ số & quyết định nhập hàng cho từng bồn
  const tankDecisionRows = useMemo(() => {
    return activeTanks.map((tank) => {
      // 1. Nhận diện mặt hàng chuẩn
      const fuelItem = matchFuelItem(tank.item_code || tank.fuel_name);
      const fuelKey = fuelItem?.fuel_type || 'RON95_III';

      // 2. Tính toán Burn Metrics
      const burn = computeTankBurnMetrics({
        tank,
        shiftLogs,
        tankDeliveries,
      });

      // 3. Dự báo Delta P: Tự động kế thừa từ GCS đối nghịch (predicted_delta_p = -forecast_profit_loss)
      let gcsKey = 'RON95-E10';
      if (fuelKey === 'DO_0001S') gcsKey = 'DO-0001S';
      else if (fuelKey === 'DO_005S') gcsKey = 'DO-005S';
      else if (fuelKey === 'RON95_V') gcsKey = 'RON95-E10-V';
      else if (fuelKey === 'E5_RON92') gcsKey = 'RON92-E5';

      const gcsFpl = activeGcs?.gcs_rows?.[gcsKey]?.forecast_profit_loss;
      const gcsDeltaP = gcsFpl !== undefined ? -Number(gcsFpl) : undefined;

      const baseDeltaP =
        gcsDeltaP ??
        marketIntelCache?.whatIfDeltaP?.[fuelKey] ??
        marketIntelCache?.forecast?.[fuelKey]?.predictedDelta ??
        (fuelKey === 'DO_0001S' ? -459 : fuelKey === 'DO_005S' ? -459 : fuelKey === 'RON95_III' ? -307 : -386);

      const effectiveDeltaP = localDeltaPOverrides[tank.id] !== undefined
        ? Number(localDeltaPOverrides[tank.id])
        : baseDeltaP;

      // 4. Dự báo chiết khấu NCC tối ưu
      const quotesPrediction = predictSupplierDiscount({
        supplierQuotes: supplierDiscountLogs,
        fuelKey,
        deltaP: effectiveDeltaP,
        freightMode,
        depotFreightMatrix,
      });

      // 5. Cước vận chuyển tùy chỉnh inline nếu có
      const effectiveFreight = inlineFreights[tank.id] !== undefined
        ? Number(inlineFreights[tank.id])
        : quotesPrediction.bestQuote.freight_fee;

      // Tính lại Net Discount thực tế sau khi điều chỉnh inline freight
      const effectiveNetDiscount = Math.max(0, quotesPrediction.bestQuote.warehouse_ck - effectiveFreight);
      const effectiveExpectedPostThuNetCk = Math.max(0, quotesPrediction.bestQuote.warehouse_ck + quotesPrediction.elasticityDelta - effectiveFreight);

      // 6. Đánh giá quyết định nhập hàng
      const decision = evaluateImportDecision({
        burnMetrics: burn,
        bestQuote: {
          ...quotesPrediction.bestQuote,
          freight_fee: effectiveFreight,
          net_discount: effectiveNetDiscount,
        },
        expectedPostThuNetCk: effectiveExpectedPostThuNetCk,
        deltaP: effectiveDeltaP,
        daysUntilThu: countdown.daysUntilThu,
      });

      return {
        tank,
        fuelItem,
        fuelKey,
        burn,
        effectiveDeltaP,
        quotesPrediction,
        effectiveFreight,
        effectiveNetDiscount,
        effectiveExpectedPostThuNetCk,
        decision,
      };
    });
  }, [
    activeTanks,
    shiftLogs,
    tankDeliveries,
    marketIntelCache,
    localDeltaPOverrides,
    supplierDiscountLogs,
    freightMode,
    depotFreightMatrix,
    inlineFreights,
    countdown.daysUntilThu,
    activeGcs,
  ]);

  // Hàm tính CK kho tốt nhất hôm nay cho từng mặt hàng
  const getBestWarehouseCk = useCallback((fuelKey) => {
    let best = 0;
    (supplierDiscountLogs || []).forEach((q) => {
      const ck = Number(q.discounts?.[fuelKey] || q.items?.[fuelKey]?.warehouse_ck || 0);
      if (ck > best) best = ck;
    });
    return best || (fuelKey === 'DO_0001S' ? 1220 : fuelKey === 'DO_005S' ? 1150 : fuelKey === 'RON95_III' ? 1200 : 1120);
  }, [supplierDiscountLogs]);

  // Đồng bộ Giá bán lẻ hiện hành (Vùng 1) từ Điều hành giá & Danh mục mặt hàng (an toàn nếu DB rỗng)
  const resolvedRetailPrices = useMemo(
    () =>
      resolveGcsRetailPrices({
        currentRetailPrices,
        fuelCategories: systemConfig?.fuelCategories,
        gcsRows: activeGcs?.gcs_rows,
      }),
    [currentRetailPrices, systemConfig?.fuelCategories, activeGcs?.gcs_rows]
  );

  // Bảng phân tích GCS & Đối nghịch Đầu mối (NOTE 1 + Tự động hóa VCB/GBL/Intraday)
  const gcsTableData = useMemo(() => {
    const rowsDef = [
      {
        itemCode: 'RON95-E10',
        fuelKey: 'RON95_III',
        shortName: 'Xăng E10 RON 95-III',
        colorBadge: 'bg-[var(--ok-soft)] text-[var(--ok)] border-[var(--line)]',
        icon: 'ph-gas-pump',
        currentPrice: resolvedRetailPrices['RON95-E10'],
      },
      {
        itemCode: 'RON95-E10-V',
        fuelKey: 'RON95_V',
        shortName: 'Xăng E10 RON 95-V',
        colorBadge: 'bg-[var(--teal-soft)] text-[var(--teal)] border-[var(--line)]',
        icon: 'ph-drop',
        currentPrice: resolvedRetailPrices['RON95-E10-V'],
      },
      {
        itemCode: 'DO-005S',
        fuelKey: 'DO_005S',
        shortName: 'Dầu DO 0,05S-II',
        colorBadge: 'bg-[var(--fuel-soft)] text-[var(--ink)] border-[var(--line)]',
        icon: 'ph-gauge',
        currentPrice: resolvedRetailPrices['DO-005S'],
      },
      {
        itemCode: 'DO-0001S',
        fuelKey: 'DO_0001S',
        shortName: 'Dầu DO 0,001S-V',
        colorBadge: 'bg-[var(--surface-muted)] text-[var(--ink)] border-[var(--line)]',
        icon: 'ph-sparkle',
        currentPrice: resolvedRetailPrices['DO-0001S'],
      },
    ];

    return rowsDef.map((def) => {
      const gcsRow = activeGcs?.gcs_rows?.[def.itemCode] || { gcs_06: 0, gnk_today: 0, forecast_profit_loss: 0 };
      const overrideCk = normalizedGcsState?.ckKhoNay?.[def.itemCode];
      const bestCk = overrideCk !== undefined && overrideCk !== null && Number.isFinite(Number(overrideCk))
        ? Number(overrideCk)
        : getBestWarehouseCk(def.fuelKey);
      const analysis = analyzeGcsInverseSignal(def.itemCode, gcsRow, def.currentPrice, bestCk, 1000);
      return {
        ...def,
        gcsRow,
        bestCk,
        hasCkOverride: overrideCk !== undefined && overrideCk !== null,
        analysis,
      };
    });
  }, [activeGcs, resolvedRetailPrices, normalizedGcsState?.ckKhoNay, getBestWarehouseCk]);

  // Helper lên lịch debounce 800ms đồng bộ GCS_MARKET_STATE lên Supabase khi người dùng chủ động sửa inline
  const scheduleGcsRemoteSync = useCallback((nextDraftState) => {
    if (gcsDebounceTimerRef.current) clearTimeout(gcsDebounceTimerRef.current);
    gcsDebounceTimerRef.current = setTimeout(async () => {
      if (typeof saveGcsMarketState !== 'function') return;
      if (isSupabaseMode() && (!isMarketSnapshotsHydrated || !canSyncMarketSnapshots)) {
        if (isSupabaseMode() && !canSyncMarketSnapshots) {
          setGcsToast('Tài khoản trạm chỉ xem — thay đổi tạm chỉ hiển thị trên máy này.');
          setTimeout(() => setGcsToast(''), 3500);
        }
        return;
      }
      const saved = await saveGcsMarketState(nextDraftState, { syncRemote: true, userInitiated: true });
      if (saved?.__syncResult?.readOnly) {
        setGcsToast('Tài khoản chỉ đọc — không có quyền ghi đè bản tin GCS toàn công ty.');
        setTimeout(() => setGcsToast(''), 3500);
      }
    }, 800);
  }, [saveGcsMarketState, isMarketSnapshotsHydrated, canSyncMarketSnapshots]);

  // Sửa nhanh inline DB GCS Lời(+)/Lỗ(-) mượt mà khi đang gõ + debounce 800ms upsert Supabase
  const handleInlineGcsFplChange = (itemCode, rawInput) => {
    const strVal = String(rawInput ?? '');
    lastLocalInlineEditAtRef.current = Date.now();
    setInlineFplDrafts((prev) => ({ ...prev, [itemCode]: strVal }));
    if (strVal.trim() === '' || strVal.trim() === '-') return;

    const parsed = Number(strVal);
    if (!Number.isFinite(parsed)) return;
    const val = Math.round(parsed);
    const costDelta = Number(activeGcs?.gcs_rows?.[itemCode]?.intraday_cost_delta_vnd || 0);
    // Quy đổi ngược về baseRows để giữ đúng số người dùng vừa nhập trên bảng hiệu lực
    const nextBaseFpl = val + costDelta;
    const nextState = {
      ...normalizedGcsState,
      __isDefaultSeed: false,
      baseRows: {
        ...normalizedGcsState.baseRows,
        [itemCode]: {
          ...(normalizedGcsState.baseRows?.[itemCode] || {}),
          forecast_profit_loss: nextBaseFpl,
        },
      },
      updatedAt: new Date().toISOString(),
    };

    if (typeof saveGcsMarketState === 'function') {
      saveGcsMarketState(nextState, { syncRemote: false, userInitiated: true });
    }
    scheduleGcsRemoteSync(nextState);

    updateLatestGcsBulletin((prev) => {
      const currentRows = { ...(prev?.gcs_rows || {}) };
      currentRows[itemCode] = {
        ...(currentRows[itemCode] || {}),
        forecast_profit_loss: nextBaseFpl,
      };
      return {
        ...prev,
        gcs_rows: currentRows,
      };
    });
  };

  // Sửa nhanh inline CK kho nay mượt mà + debounce 800ms upsert Supabase
  const handleInlineCkKhoChange = (itemCode, rawInput) => {
    const strVal = String(rawInput ?? '');
    lastLocalInlineEditAtRef.current = Date.now();
    setInlineCkDrafts((prev) => ({ ...prev, [itemCode]: strVal }));
    const cleanStr = strVal.trim();
    const nextCkMap = { ...(normalizedGcsState.ckKhoNay || {}) };
    if (cleanStr === '') {
      delete nextCkMap[itemCode];
    } else {
      const parsed = Number(cleanStr);
      if (!Number.isFinite(parsed) || parsed < 0) return;
      nextCkMap[itemCode] = Math.round(parsed);
    }

    const nextState = {
      ...normalizedGcsState,
      __isDefaultSeed: false,
      ckKhoNay: nextCkMap,
      updatedAt: new Date().toISOString(),
    };
    if (typeof saveGcsMarketState === 'function') {
      saveGcsMarketState(nextState, { syncRemote: false, userInitiated: true });
    }
    scheduleGcsRemoteSync(nextState);
  };

  // Bật / tắt chế độ Ước tính MOPS theo phiên Live (CHỈ đồng bộ DB nếu đã có snapshot GCS thật, tuyệt đối không đẩy seed 17/11 lên DB)
  const handleToggleLiveMopsEstimate = async () => {
    const nextEnabled = !normalizedGcsState.useLiveMopsEstimate;
    const isSeedState = normalizedGcsState.__isDefaultSeed === true;
    const shouldSyncRemote = !isSeedState && isMarketSnapshotsHydrated && canSyncMarketSnapshots;
    const nextState = {
      ...normalizedGcsState,
      useLiveMopsEstimate: nextEnabled,
      updatedAt: isSeedState ? normalizedGcsState.updatedAt : new Date().toISOString(),
    };
    if (typeof saveGcsMarketState === 'function') {
      await saveGcsMarketState(nextState, {
        syncRemote: shouldSyncRemote,
        userInitiated: !isSeedState,
      });
    }
    setGcsToast(
      nextEnabled
        ? 'Đã bật ước tính MOPS theo phiên Live từ RB=F và HO=F.'
        : 'Đã tắt ước tính, hiển thị theo số liệu MOPS chốt chính thức.'
    );
    setTimeout(() => setGcsToast(''), 3500);
  };

  // Xử lý nạp ảnh Bản tin GCS (Ctrl+V / Drop / File Input)
  const processUploadedGcsImage = async (fileOrBlob) => {
    if (!fileOrBlob) return;
    setLastGcsImageSource(fileOrBlob);
    setIsParsingGcsImage(true);
    setGcsParseStatus('IDLE');
    setGcsParseMessage('Đang quét ảnh bản tin bằng Gemini Vision...');
    try {
      if (typeof fileOrBlob === 'string') {
        setGcsImagePreview(fileOrBlob);
      } else {
        const reader = new FileReader();
        reader.onload = (ev) => {
          setGcsImagePreview(ev.target.result);
        };
        reader.readAsDataURL(fileOrBlob);
      }

      const res = await parseGcsImage(fileOrBlob, {
        supabase,
      });

      if (res?.success && res?.data) {
        setGcsFormState((prev) => ({
          ...res.data,
          forecast_thu_date: resolveEffectiveGcsPeriodDate(
            res.data.forecast_thu_date || prev?.forecast_thu_date || effectiveGcsPeriodDate
          ),
        }));
        setGcsParseStatus('SUCCESS');
        const durSec =
          typeof res.durationMs === 'number'
            ? `${(res.durationMs / 1000).toFixed(1).replace('.', ',')}s`
            : '';
        const metaParts = [];
        if (res.model) metaParts.push(res.model);
        if (durSec) metaParts.push(durSec);
        if (res.fallbackUsed) metaParts.push('tự động chuyển dự phòng');
        const fallbackBanner = metaParts.length > 0
          ? `Đã bóc tách bằng AI (${metaParts.join(' • ')}) — vui lòng đối chiếu trước khi bấm Áp dụng.`
          : 'Đã bóc tách số liệu từ ảnh bằng AI — vui lòng đối chiếu trước khi bấm Áp dụng.';
        setGcsParseMessage(String(res.message || fallbackBanner).replace(/!+$/g, '.'));
      } else {
        setGcsParseStatus('ERROR');
        const baseError = String(
          res?.message ||
            res?.error ||
            'Không thể bóc tách ảnh bằng AI. Vui lòng đối chiếu và nhập số liệu thủ công.'
        ).replace(/!+$/g, '.');
        let diagSuffix = '';
        if (Array.isArray(res?.attemptDetails) && res.attemptDetails.length > 0) {
          const perModelLog = res.attemptDetails.map((d) => `${d.model}: ${d.outcome}`).join(' | ');
          if (!baseError.includes(res.attemptDetails[0].model)) {
            diagSuffix = ` (${perModelLog})`;
          }
        } else if (
          Array.isArray(res?.attemptedModels) &&
          res.attemptedModels.length > 0 &&
          !baseError.includes(res.attemptedModels[0])
        ) {
          diagSuffix = ` (Đã thử: ${res.attemptedModels.join(' -> ')})`;
        }
        setGcsParseMessage(`${baseError}${diagSuffix}`);
      }
    } catch (err) {
      console.error('Error parsing GCS image:', err);
      setGcsParseStatus('ERROR');
      setGcsParseMessage(
        `Lỗi đọc ảnh: ${String(err?.message || 'Không xác định').replace(/!+$/g, '')}. Vui lòng đối chiếu và nhập thủ công.`
      );
    } finally {
      setIsParsingGcsImage(false);
    }
  };

  const handleRescanGcsImage = () => {
    const source = lastGcsImageSource || gcsImagePreview;
    if (!source || isParsingGcsImage) return;
    processUploadedGcsImage(source);
  };

  // Bắt sự kiện Paste Ctrl+V toàn cục khi Modal GCS mở
  const handleGlobalPaste = useCallback(async (e) => {
    if (!isGcsModalOpen) return;
    const items = e.clipboardData?.items;
    if (!items) return;

    for (let i = 0; i < items.length; i++) {
      if (items[i].type && items[i].type.indexOf('image') !== -1) {
        const file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          processUploadedGcsImage(file);
          break;
        }
      }
    }
  }, [isGcsModalOpen, effectiveGcsPeriodDate]);

  useEffect(() => {
    window.addEventListener('paste', handleGlobalPaste);
    return () => window.removeEventListener('paste', handleGlobalPaste);
  }, [handleGlobalPaste]);

  const handleLoadSampleGcs = () => {
    setGcsFormState({
      ...SAMPLE_GCS_BULLETIN_1711,
      forecast_thu_date: resolveEffectiveGcsPeriodDate(SAMPLE_GCS_BULLETIN_1711.forecast_thu_date),
    });
    setGcsParseStatus('SUCCESS');
    setGcsParseMessage('Đã nạp bộ số liệu tham chiếu chuẩn ngày 17/11/2026.');
  };

  const handleApplyGcsBulletin = async () => {
    const nowIso = new Date().toISOString();
    const newBulletin = {
      ...gcsFormState,
      id: `gcs-${gcsFormState.bulletin_date || getTodayVN()}`,
      updated_at: nowIso,
    };
    addGcsBulletin(newBulletin);

    const nextGcsState = normalizeGcsMarketState(
      {
        baseMops: newBulletin.mops,
        mopsDate: newBulletin.bulletin_date || getTodayVN(),
        periodLabel: newBulletin.forecast_thu_date || '',
        e100Price: newBulletin.mops?.e100_price,
        isVcbManualOverride: Boolean(newBulletin.isVcbManualOverride),
        manualVcb: newBulletin.mops?.vcb_sell,
        ckKhoNay: normalizedGcsState.ckKhoNay || {},
        baseRows: newBulletin.gcs_rows,
        useLiveMopsEstimate: false, // Tự động tắt ước tính để hiển thị đúng số chốt mới vừa dán
        updatedAt: nowIso,
        __isDefaultSeed: false,
      },
      newBulletin
    );
    delete nextGcsState.__isDefaultSeed;

    let syncResult = null;
    if (typeof saveGcsMarketState === 'function') {
      const saved = await saveGcsMarketState(nextGcsState, { syncRemote: true, userInitiated: true });
      syncResult = saved?.__syncResult || null;
    }

    setInlineFplDrafts({});
    setInlineCkDrafts({});
    setIsGcsModalOpen(false);
    if (syncResult?.readOnly) {
      setGcsToast('Đã hiển thị bản tin mới tạm trên máy (chỉ Giám đốc / Kế toán trưởng được lưu GCS lên hệ thống).');
    } else if (syncResult?.error && !syncResult?.skipped) {
      setGcsToast(`Đã cập nhật bảng GCS cục bộ nhưng đồng bộ Supabase lỗi: ${syncResult.error}`);
    } else {
      setGcsToast('Đã lưu MOPS chốt mới, tắt ước tính phiên và đồng bộ bảng GCS lên Supabase.');
    }
    setTimeout(() => setGcsToast(''), 4500);
  };

  // Xử lý nạp tin nhắn Zalo bằng Regex & AI
  const handleParseZaloMessage = () => {
    if (!zaloText.trim()) {
      setZaloParseBanner('Vui lòng dán nội dung tin nhắn Zalo báo giá vào ô phía dưới.');
      return;
    }
    const parsed = parseSupplierQuoteText(zaloText);
    setParsedQuoteForm({
      supplier_name: parsed.supplier_name,
      depot_name: parsed.depot_name,
      freight_fee: parsed.freight_fee,
      discounts: { ...parsed.discounts },
      raw_message: parsed.raw_message,
    });
    setZaloParseBanner(`✓ Đã nhận diện: ${parsed.supplier_name} (${parsed.depot_name}) - Cước: ${parsed.freight_fee}đ/L`);
    setTimeout(() => setZaloParseBanner(''), 3000);
  };

  // Xử lý lưu báo giá Zalo vào state & xếp hạng ngay lập tức
  const handleSaveParsedQuote = () => {
    const newQuote = {
      id: Date.now(),
      quote_date: getTodayVN(),
      quote_time: new Date().toTimeString().slice(0, 5),
      supplier_name: parsedQuoteForm.supplier_name || 'NCC Mới',
      depot_name: parsedQuoteForm.depot_name || 'Kho Cát Lái',
      depot_code: parsedQuoteForm.depot_name?.toLowerCase().includes('nhà bè') ? 'KHO_NHA_BE' : 'KHO_CAT_LAI',
      freight_fee: Number(parsedQuoteForm.freight_fee || 120),
      discounts: {
        RON95_III: Number(parsedQuoteForm.discounts.RON95_III || 0),
        RON95_V: Number(parsedQuoteForm.discounts.RON95_V || 0),
        DO_005S: Number(parsedQuoteForm.discounts.DO_005S || 0),
        DO_0001S: Number(parsedQuoteForm.discounts.DO_0001S || 0),
      },
      raw_message: parsedQuoteForm.raw_message || zaloText,
    };

    if (addSupplierDiscountLog) {
      addSupplierDiscountLog(newQuote);
    }
    setZaloParseBanner('Đã lưu báo giá vào hệ thống và cập nhật bảng xếp hạng.');
    setZaloText('');
    setTimeout(() => setZaloParseBanner(''), 3500);
  };

  // Bảng xếp hạng Top NCC hôm nay theo Chiết Khấu Ròng Về Bồn (CK kho - Cước) cho mặt hàng tab đang chọn
  const rankedQuotesToday = useMemo(() => {
    const quotes = Array.isArray(supplierDiscountLogs) ? supplierDiscountLogs : [];
    const list = quotes.map((q) => {
      const grossCk = Number(q.discounts?.[chartFuelTab] || 0);
      const freight = Number(q.freight_fee ?? 120);
      const netCk = grossCk - freight;
      return {
        ...q,
        grossCk,
        freight,
        netCk,
      };
    });

    list.sort((a, b) => b.netCk - a.netCk);
    const topNet = list[0]?.netCk || 0;

    return list.map((item, idx) => ({
      ...item,
      rank: idx + 1,
      diffToTop: topNet - item.netCk,
    }));
  }, [supplierDiscountLogs, chartFuelTab]);

  // Dữ liệu cho biểu đồ Recharts: Diễn biến Chiết khấu Kho & Chiết khấu Ròng 7 ngày
  const chartData = useMemo(() => {
    // Lấy chiết khấu hiện tại của top quote
    const topQuote = rankedQuotesToday[0] || { grossCk: 1120, freight: 120, netCk: 1000 };
    const curGross = topQuote.grossCk || 1120;
    const curFreight = topQuote.freight || 120;
    const curNet = topQuote.netCk || 1000;

    // Dự phóng sau Thứ Năm: lấy theo ΔP hiệu lực từ GCS + Intraday Estimator
    const deltaP =
      activeGcs?.effectiveDeltaPByFuel?.[chartFuelTab] ??
      marketIntelCache?.forecast?.[chartFuelTab]?.predictedDelta ??
      280;
    const elasticityDelta = deltaP < 0 ? Math.round(Math.abs(deltaP) * 0.45) : -Math.round(deltaP * 0.40);
    const postThuGross = Math.max(300, curGross + elasticityDelta);
    const postThuNet = Math.max(150, postThuGross - curFreight);

    return [
      { day: 'T2 (17/11)', grossCk: curGross - 170, netCk: curNet - 170, type: 'Lịch sử' },
      { day: 'T3 (18/11)', grossCk: curGross - 100, netCk: curNet - 100, type: 'Lịch sử' },
      { day: 'T4 (19/11)', grossCk: curGross - 40, netCk: curNet - 40, type: 'Lịch sử' },
      { day: 'T5 (Hiện tại)', grossCk: curGross, netCk: curNet, type: 'Hôm nay' },
      { day: 'T5 Sau 15h', grossCk: postThuGross, netCk: postThuNet, projectedGross: postThuGross, projectedNet: postThuNet, type: 'Dự phóng' },
      { day: 'T6 (Dự phóng)', grossCk: postThuGross + 30, netCk: postThuNet + 30, projectedGross: postThuGross + 30, projectedNet: postThuNet + 30, type: 'Dự phóng' },
      { day: 'T7 (Dự phóng)', grossCk: postThuGross + 50, netCk: postThuNet + 50, projectedGross: postThuGross + 50, projectedNet: postThuNet + 50, type: 'Dự phóng' },
    ];
  }, [rankedQuotesToday, activeGcs?.effectiveDeltaPByFuel, marketIntelCache?.forecast, chartFuelTab]);

  // Cập nhật Real-time từ Edge Function (hỗ trợ cả chạy nền lẫn bấm nút chủ động)
  const runRealtimeSync = useCallback(async ({ background = false, forceRefresh = false } = {}) => {
    if (autoSyncLockRef.current) return null;
    autoSyncLockRef.current = true;

    if (!background) {
      setIsRefreshing(true);
      setRefreshBanner('');
    }

    try {
      const res = await fetchMarketIntelRealtime({ forceRefresh });
      if (!background) {
        if (res?.success) {
          setRefreshBanner(
            res.live
              ? 'Đã đồng bộ giá dầu và tỷ giá VCB trực tuyến.'
              : 'Đã làm mới dữ liệu từ bộ nhớ đệm.'
          );
        } else {
          setRefreshBanner('Không thể kết nối máy chủ cập nhật giá trực tuyến, đang giữ dữ liệu bộ nhớ đệm.');
        }
      }
      return res;
    } catch {
      if (!background) {
        setRefreshBanner('Không thể kết nối máy chủ cập nhật giá trực tuyến, đang giữ dữ liệu bộ nhớ đệm.');
      }
      return { success: false, live: false };
    } finally {
      autoSyncLockRef.current = false;
      if (!background) {
        setIsRefreshing(false);
        setTimeout(() => setRefreshBanner(''), 4000);
      }
    }
  }, [fetchMarketIntelRealtime]);

  // Tách rạch ròi 2 khóa snapshot: Cập nhật Real-time CHỈ cập nhật WORLD_MACRO_TICKERS, tuyệt đối không chạm GCS_MARKET_STATE
  const handleTriggerRealtimeRefresh = async () => {
    await runRealtimeSync({ background: false, forceRefresh: true });
  };

  // Refetch dự phòng khi cửa sổ/tab di động lấy lại focus (debounce 2.5s) chống WebSocket ngủ
  useEffect(() => {
    const supabaseMode = isSupabaseMode() && isSupabaseConfigured && Boolean(supabase);
    if (!supabaseMode || !userProfile?.company_id || typeof refreshMarketSnapshots !== 'function') return undefined;

    const triggerDebouncedRefresh = () => {
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < 2500) return;
      lastFocusRefreshRef.current = now;
      refreshMarketSnapshots(userProfile.company_id);
    };
    const onFocus = () => triggerDebouncedRefresh();
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) triggerDebouncedRefresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [userProfile?.company_id, refreshMarketSnapshots]);

  // Sau khi DataContext đã hydrate xong từ Supabase, chỉ DIRECTOR/ACCOUNTANT mới làm mới nền WORLD_MACRO_TICKERS nếu stale
  useEffect(() => {
    const supabaseMode = isSupabaseMode() && isSupabaseConfigured && Boolean(supabase);
    if (!supabaseMode || !userProfile?.company_id) return;
    if (!isMarketSnapshotsHydrated || !canSyncMarketSnapshots) return;
    if (bootstrappedCompanyRef.current === userProfile.company_id || autoSyncLockRef.current) return;
    bootstrappedCompanyRef.current = userProfile.company_id;

    if (isMarketSnapshotStale(marketIntelCache)) {
      runRealtimeSync({ background: true, forceRefresh: false });
    }
  }, [
    userProfile?.company_id,
    isMarketSnapshotsHydrated,
    canSyncMarketSnapshots,
    marketIntelCache,
    runRealtimeSync,
  ]);

  // Xử lý xác nhận lệnh nhập từ Modal
  const handleConfirmOrder = () => {
    if (!orderModalTank) return;
    setOrderModalSuccess(`Đã lập lệnh nhập ${formatNumber(orderTruckVolume)} L ${orderModalTank.fuelItem.fuel_name} cho ${orderModalTank.tank.tank_name}.`);
    setTimeout(() => {
      setOrderModalTank(null);
      setOrderModalSuccess('');
    }, 2000);
  };

  return (
    <div className="space-y-[20px]">
      {/* HEADER + TỐI ĐA 1 NÚT CHÍNH */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="erp-page-title">Bảng tin thị trường</h1>
          <p className="text-[13px] leading-5 text-[var(--mute)]">
            Theo dõi giá dầu thô, tỷ giá VCB, bảng giá cơ sở GCS và đề xuất nhập hàng bồn trạm
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            className={`inline-flex items-center gap-2 h-[32px] px-3 rounded-[var(--radius-md)] border text-[12px] font-semibold ${
              countdown.isPeakWindow
                ? 'bg-[var(--fuel-soft)] text-[var(--ink)] border-[var(--fuel)]'
                : 'bg-[var(--surface)] text-[var(--ink)] border-[var(--line)]'
            }`}
          >
            <i className="ph ph-clock-countdown text-[14px] text-[var(--teal)]" aria-hidden="true" />
            <span>Tới 15:00 Thứ Năm:</span>
            <span className="erp-mono tabular-nums font-semibold">
              {countdown.formattedCountdown}
            </span>
            {countdown.isPeakWindow && (
              <Badge tone="fuel" variant="soft">
                Cao điểm
              </Badge>
            )}
          </div>

          <Badge tone={marketIntelCache?.isLive ? 'ok' : 'neutral'} variant="dot">
            {marketIntelCache?.isLive
              ? (() => {
                  const hhmm = formatMarketTimeHHMM(marketIntelCache?.lastUpdated);
                  return hhmm ? `Trực tuyến • ${hhmm}` : 'Trực tuyến';
                })()
              : 'Bộ nhớ đệm'}
          </Badge>

          <Button
            variant="primary"
            size="md"
            icon={isRefreshing ? 'ph-spinner' : 'ph-arrows-clockwise'}
            disabled={isRefreshing}
            onClick={handleTriggerRealtimeRefresh}
          >
            {isRefreshing ? 'Đang nạp...' : 'Cập nhật Real-time'}
          </Button>
        </div>
      </div>

      {refreshBanner && (
        <div className="px-3 py-2.5 rounded-[var(--radius-md)] bg-[var(--teal-soft)] border border-[var(--line)] text-[var(--ink)] text-[13px] font-medium flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <i className="ph ph-info text-[16px] text-[var(--teal)] shrink-0" aria-hidden="true" />
            <span>{refreshBanner}</span>
          </div>
          <Button variant="link" size="sm" onClick={() => setRefreshBanner('')}>
            Đóng
          </Button>
        </div>
      )}

      {/* KHỐI 1: REAL-TIME TICKER (4 THẺ KPI PHẲNG) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-[16px]">
        {/* Card 1: Dầu thô Brent */}
        <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-[16px] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="erp-label">{activeTickers.brent.name}</span>
            <Badge tone="neutral" variant="soft">
              <span className="erp-mono">{activeTickers.brent.symbol}</span>
            </Badge>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="erp-kpi-value">
              ${formatNumber(activeTickers.brent.price, 2)}
            </span>
            <span className="text-[11px] font-semibold text-[var(--mute)]">{activeTickers.brent.unit}</span>
          </div>
          <div className="flex items-center justify-between text-[12px] pt-2 border-t border-[var(--line)]">
            <span
              className={`font-semibold erp-mono tabular-nums inline-flex items-center gap-1 ${
                activeTickers.brent.change24hPct >= 0 ? 'text-[var(--ok)]' : 'text-[var(--flame)]'
              }`}
            >
              <i className={`ph ${activeTickers.brent.change24hPct >= 0 ? 'ph-trend-up' : 'ph-trend-down'} text-[14px]`} aria-hidden="true" />
              24h: {activeTickers.brent.change24hPct >= 0 ? '+' : ''}{activeTickers.brent.change24hPct}%
            </span>
            <span className="text-[11px] text-[var(--mute)] tabular-nums">
              vs T5: <b className="text-[var(--ink)]">{activeTickers.brent.changeSinceThuPct >= 0 ? '+' : ''}{activeTickers.brent.changeSinceThuPct}%</b>
            </span>
          </div>
        </div>

        {/* Card 2: Xăng RBOB */}
        <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-[16px] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="erp-label">{activeTickers.rbob.name}</span>
            <Badge tone="neutral" variant="soft">
              <span className="erp-mono">{activeTickers.rbob.symbol}</span>
            </Badge>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="erp-kpi-value">
              ${formatNumber(activeTickers.rbob.price, 4)}
            </span>
            <span className="text-[11px] font-semibold text-[var(--mute)]">{activeTickers.rbob.unit}</span>
          </div>
          <div className="flex items-center justify-between text-[12px] pt-2 border-t border-[var(--line)]">
            <span
              className={`font-semibold erp-mono tabular-nums inline-flex items-center gap-1 ${
                activeTickers.rbob.change24hPct >= 0 ? 'text-[var(--ok)]' : 'text-[var(--flame)]'
              }`}
            >
              <i className={`ph ${activeTickers.rbob.change24hPct >= 0 ? 'ph-trend-up' : 'ph-trend-down'} text-[14px]`} aria-hidden="true" />
              24h: {activeTickers.rbob.change24hPct >= 0 ? '+' : ''}{activeTickers.rbob.change24hPct}%
            </span>
            <span className="text-[11px] text-[var(--mute)] tabular-nums">
              vs T5: <b className="text-[var(--ink)]">{activeTickers.rbob.changeSinceThuPct >= 0 ? '+' : ''}{activeTickers.rbob.changeSinceThuPct}%</b>
            </span>
          </div>
        </div>

        {/* Card 3: Dầu ULSD / Gasoil */}
        <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-[16px] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="erp-label">{activeTickers.gasoil.name}</span>
            <Badge tone="neutral" variant="soft">
              <span className="erp-mono">{activeTickers.gasoil.symbol}</span>
            </Badge>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="erp-kpi-value">
              ${formatNumber(activeTickers.gasoil.price, 4)}
            </span>
            <span className="text-[11px] font-semibold text-[var(--mute)]">{activeTickers.gasoil.unit}</span>
          </div>
          <div className="flex items-center justify-between text-[12px] pt-2 border-t border-[var(--line)]">
            <span
              className={`font-semibold erp-mono tabular-nums inline-flex items-center gap-1 ${
                activeTickers.gasoil.change24hPct >= 0 ? 'text-[var(--ok)]' : 'text-[var(--flame)]'
              }`}
            >
              <i className={`ph ${activeTickers.gasoil.change24hPct >= 0 ? 'ph-trend-up' : 'ph-trend-down'} text-[14px]`} aria-hidden="true" />
              24h: {activeTickers.gasoil.change24hPct >= 0 ? '+' : ''}{activeTickers.gasoil.change24hPct}%
            </span>
            <span className="text-[11px] text-[var(--mute)] tabular-nums">
              vs T5: <b className="text-[var(--ink)]">{activeTickers.gasoil.changeSinceThuPct >= 0 ? '+' : ''}{activeTickers.gasoil.changeSinceThuPct}%</b>
            </span>
          </div>
        </div>

        {/* Card 4: Tỷ giá USD/VND Bán VCB */}
        <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-[16px] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="erp-label">{activeTickers.usdVnd.name}</span>
            <Badge tone="teal" variant="soft">
              <span className="erp-mono">{activeTickers.usdVnd.symbol}</span>
            </Badge>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="erp-kpi-value text-[var(--teal)]">
              {formatNumber(activeTickers.usdVnd.price)}
            </span>
            <span className="text-[11px] font-semibold text-[var(--mute)]">{activeTickers.usdVnd.unit}</span>
          </div>
          <div className="flex items-center justify-between text-[12px] pt-2 border-t border-[var(--line)]">
            <span
              className={`font-semibold erp-mono tabular-nums inline-flex items-center gap-1 ${
                activeTickers.usdVnd.change24hVnd >= 0 ? 'text-[var(--flame)]' : 'text-[var(--ok)]'
              }`}
            >
              <i className={`ph ${activeTickers.usdVnd.change24hVnd >= 0 ? 'ph-trend-up' : 'ph-trend-down'} text-[14px]`} aria-hidden="true" />
              24h: {activeTickers.usdVnd.change24hVnd >= 0 ? '+' : ''}{activeTickers.usdVnd.change24hVnd} đ
            </span>
            <span className="text-[11px] text-[var(--mute)] tabular-nums">
              vs T5: <b className="text-[var(--ink)]">{activeTickers.usdVnd.changeSinceThuVnd >= 0 ? '+' : ''}{activeTickers.usdVnd.changeSinceThuVnd} đ</b>
            </span>
          </div>
        </div>
      </div>

      {/* KHỐI 1B: BẢNG GIÁ CƠ SỞ (GCS) & ĐỐI NGHỊCH ĐẦU MỐI */}
      <DataTableShell>
        <div className="px-4 py-3 border-b border-[var(--line)] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="erp-card-title">Giá cơ sở (GCS) & Đối nghịch đầu mối</h3>
              <Badge tone={activeGcs.useLiveMopsEstimate ? 'fuel' : 'teal'} variant="soft">
                {activeGcs.useLiveMopsEstimate
                  ? `Ước tính theo phiên • Gốc MOPS ${formatDateShort(activeGcs.bulletin_date)}`
                  : `MOPS chốt ${formatDateShort(activeGcs.bulletin_date)}`}
              </Badge>
              {mopsOutdatedInfo.isOutdated && (
                <Badge tone="fuel" variant="soft">
                  <i className="ph ph-warning-circle text-[13px] mr-1" aria-hidden="true" />
                  MOPS gốc cũ ({mopsOutdatedInfo.mopsShort}) — cần dán bản tin mới
                </Badge>
              )}
              <Badge tone="neutral" variant="soft">
                Kỳ {formatDateShort(effectiveGcsPeriodDate)}
              </Badge>
            </div>
            <p className="text-[12px] text-[var(--mute)]">
              GCS (+) Đầu mối lời → GBL giảm · GCS (-) Đầu mối lỗ → GBL tăng
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              role="switch"
              aria-checked={activeGcs.useLiveMopsEstimate}
              onClick={handleToggleLiveMopsEstimate}
              className={`h-[32px] px-3 rounded-[var(--radius-md)] border text-[12px] font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer ${
                activeGcs.useLiveMopsEstimate
                  ? 'bg-[var(--teal-soft)] border-[var(--teal)] text-[var(--teal)]'
                  : 'bg-[var(--surface-muted)] border-[var(--line)] text-[var(--ink-2)] hover:border-[var(--line-strong)]'
              }`}
            >
              <i
                className={`ph ${activeGcs.useLiveMopsEstimate ? 'ph-toggle-right' : 'ph-toggle-left'} text-[16px]`}
                aria-hidden="true"
              />
              <span>Ước tính MOPS theo phiên Live</span>
            </button>

            <Button
              variant="secondary"
              size="md"
              icon="ph-image"
              onClick={() => {
                setGcsParseStatus('IDLE');
                setGcsParseMessage('');
                setGcsFormState({
                  bulletin_date: normalizedGcsState.mopsDate,
                  forecast_thu_date: effectiveGcsPeriodDate,
                  mops: {
                    ...normalizedGcsState.baseMops,
                    vcb_sell: activeGcs.effectiveVcb,
                  },
                  gcs_rows: normalizedGcsState.baseRows,
                  isVcbManualOverride: normalizedGcsState.isVcbManualOverride,
                });
                setIsGcsModalOpen(true);
              }}
            >
              Dán ảnh / Cập nhật GCS
            </Button>
          </div>
        </div>

        {/* Dải chỉ số MOPS & Tỷ giá gọn */}
        <div className="px-4 py-3 border-b border-[var(--line)] bg-[var(--surface-muted)] grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-2.5 space-y-0.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--mute)]">
              <span className="font-semibold text-[var(--ink)]">MG95 (RON95)</span>
              <span>USD/bbl</span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-[15px] font-bold text-[var(--ink)] tabular-nums">
                ${formatNumber(activeGcs?.mops?.mg95?.price, 2)}
              </span>
              <span
                className={`text-[11px] erp-mono font-semibold inline-flex items-center gap-0.5 ${
                  (activeGcs?.mops?.mg95?.change || 0) >= 0 ? 'text-[var(--ok)]' : 'text-[var(--flame)]'
                }`}
              >
                {(activeGcs?.mops?.mg95?.change || 0) >= 0 ? '+' : ''}
                {Number(activeGcs?.mops?.mg95?.change || 0).toFixed(2)}
              </span>
            </div>
          </div>

          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-2.5 space-y-0.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--mute)]">
              <span className="font-semibold text-[var(--ink)]">MG92 (E5)</span>
              <span>USD/bbl</span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-[15px] font-bold text-[var(--ink)] tabular-nums">
                ${formatNumber(activeGcs?.mops?.mg92?.price, 2)}
              </span>
              <span
                className={`text-[11px] erp-mono font-semibold ${
                  (activeGcs?.mops?.mg92?.change || 0) >= 0 ? 'text-[var(--ok)]' : 'text-[var(--flame)]'
                }`}
              >
                {(activeGcs?.mops?.mg92?.change || 0) >= 0 ? '+' : ''}
                {Number(activeGcs?.mops?.mg92?.change || 0).toFixed(2)}
              </span>
            </div>
          </div>

          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-2.5 space-y-0.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--mute)]">
              <span className="font-semibold text-[var(--ink)]">DO 500ppm</span>
              <span>0,05S</span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-[15px] font-bold text-[var(--ink)] tabular-nums">
                ${formatNumber(activeGcs?.mops?.do_500ppm?.price, 2)}
              </span>
              <span
                className={`text-[11px] erp-mono font-semibold ${
                  (activeGcs?.mops?.do_500ppm?.change || 0) >= 0 ? 'text-[var(--ok)]' : 'text-[var(--flame)]'
                }`}
              >
                {(activeGcs?.mops?.do_500ppm?.change || 0) >= 0 ? '+' : ''}
                {Number(activeGcs?.mops?.do_500ppm?.change || 0).toFixed(2)}
              </span>
            </div>
          </div>

          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-2.5 space-y-0.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--mute)]">
              <span className="font-semibold text-[var(--ink)]">DO 10ppm</span>
              <span>0,001S-V</span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-[15px] font-bold text-[var(--ink)] tabular-nums">
                ${formatNumber(activeGcs?.mops?.do_10ppm?.price, 2)}
              </span>
              <span
                className={`text-[11px] erp-mono font-semibold ${
                  (activeGcs?.mops?.do_10ppm?.change || 0) >= 0 ? 'text-[var(--ok)]' : 'text-[var(--flame)]'
                }`}
              >
                {(activeGcs?.mops?.do_10ppm?.change || 0) >= 0 ? '+' : ''}
                {Number(activeGcs?.mops?.do_10ppm?.change || 0).toFixed(2)}
              </span>
            </div>
          </div>

          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-2.5 space-y-0.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--mute)]">
              <span className="font-semibold text-[var(--ink)]">VCB Bán</span>
              <span className={activeGcs.isVcbLive ? 'text-[var(--teal)] font-semibold' : 'text-[var(--mute)]'}>
                {activeGcs.isVcbLive ? 'VCB Live' : activeGcs.isVcbManualOverride ? 'VCB Nhập tay' : 'VND/USD'}
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-[15px] font-bold text-[var(--teal)] tabular-nums">
                {formatNumber(activeGcs?.mops?.vcb_sell?.price)}
              </span>
              <span
                className={`text-[11px] erp-mono font-semibold ${
                  (activeGcs?.mops?.vcb_sell?.change || 0) >= 0 ? 'text-[var(--flame)]' : 'text-[var(--ok)]'
                }`}
              >
                {(activeGcs?.mops?.vcb_sell?.change || 0) >= 0 ? '+' : ''}{activeGcs?.mops?.vcb_sell?.change || 0} đ
              </span>
            </div>
          </div>

          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-2.5 space-y-0.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--mute)]">
              <span className="font-semibold text-[var(--ink)]">E100 Cồn</span>
              <span>VND/L</span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-[15px] font-bold text-[var(--ink)] tabular-nums">
                {formatNumber(activeGcs?.mops?.e100_price || 17381)}
              </span>
              <span className="text-[11px] text-[var(--mute)] erp-mono">đ/L</span>
            </div>
          </div>
        </div>

        {/* Bảng 4 dòng Mặt hàng & Tín hiệu Đối nghịch */}
        <table className="erp-table">
          <thead>
            <tr>
              <th>Mặt hàng</th>
              <th className="num">GBL hiện hành</th>
              <th>GCS-06 / GNK ngày</th>
              <th className="num">DB GCS Lời(+)/Lỗ(-)</th>
              <th className="num">Dự báo GBL 15:00 T5 (ΔP)</th>
              <th className="num">CK kho nay vs cân bằng</th>
              <th>Tín hiệu đối nghịch</th>
            </tr>
          </thead>
          <tbody>
            {gcsTableData.map((row) => (
              <tr key={row.itemCode}>
                <td>
                  <div className="flex items-center gap-2">
                    <span className={`w-7 h-7 rounded-[var(--radius-md)] flex items-center justify-center border shrink-0 ${row.colorBadge}`}>
                      <i className={`ph ${row.icon} text-[14px]`} aria-hidden="true" />
                    </span>
                    <div>
                      <div className="font-semibold text-[var(--ink)] text-[13px]">{row.shortName}</div>
                      <div className="text-[11px] text-[var(--mute)] erp-mono">{row.itemCode}</div>
                    </div>
                  </div>
                </td>

                <td className="num font-semibold text-[var(--ink)]">{formatVND(row.currentPrice)}</td>

                <td className="erp-mono tabular-nums text-[var(--ink-2)]">
                  <span>{row.gcsRow.gcs_06 || 0}</span>
                  <span className="text-[var(--mute)] mx-1">/</span>
                  <span>{row.gcsRow.gnk_today || 0}</span>
                </td>

                <td className="num">
                  <div className="inline-flex items-center gap-1 justify-end">
                    <input
                      type="number"
                      step="10"
                      value={
                        inlineFplDrafts[row.itemCode] !== undefined
                          ? inlineFplDrafts[row.itemCode]
                          : (row.gcsRow.forecast_profit_loss ?? 0)
                      }
                      onChange={(e) => handleInlineGcsFplChange(row.itemCode, e.target.value)}
                      onBlur={() =>
                        setInlineFplDrafts((prev) => {
                          if (!(row.itemCode in prev)) return prev;
                          const next = { ...prev };
                          delete next[row.itemCode];
                          return next;
                        })
                      }
                      className={`erp-input erp-mono w-24 min-w-[96px] px-2.5 text-right font-semibold tabular-nums ${
                        (row.gcsRow.forecast_profit_loss || 0) > 0
                          ? 'border-[var(--ok)] text-[var(--ok)]'
                          : (row.gcsRow.forecast_profit_loss || 0) < 0
                          ? 'border-[var(--flame)] text-[var(--flame)]'
                          : ''
                      }`}
                      title="Nhập mức Lời (+)/Lỗ (-) của đầu mối để kiểm tra đối nghịch"
                    />
                    <span className="text-[11px] font-semibold text-[var(--mute)]">đ</span>
                  </div>
                </td>

                <td className="num">
                  <div className="inline-flex flex-col items-end gap-0.5">
                    <Badge
                      tone={row.analysis.predicted_delta_p > 0 ? 'ok' : row.analysis.predicted_delta_p < 0 ? 'flame' : 'neutral'}
                      variant="soft"
                    >
                      <span className="erp-mono tabular-nums">
                        {row.analysis.predicted_delta_p > 0 ? '+' : ''}
                        {formatNumber(row.analysis.predicted_delta_p)} đ/L
                      </span>
                    </Badge>
                    <span className="text-[11px] text-[var(--mute)]">
                      {row.analysis.predicted_delta_p > 0
                        ? 'Dự báo tăng'
                        : row.analysis.predicted_delta_p < 0
                        ? 'Dự báo giảm'
                        : 'Đi ngang'}
                    </span>
                  </div>
                </td>

                <td className="num">
                  <div className="inline-flex flex-col items-end gap-0.5">
                    <div className="inline-flex items-center gap-1 justify-end">
                      <input
                        type="number"
                        step="10"
                        min="0"
                        value={
                          inlineCkDrafts[row.itemCode] !== undefined
                            ? inlineCkDrafts[row.itemCode]
                            : row.bestCk
                        }
                        onChange={(e) => handleInlineCkKhoChange(row.itemCode, e.target.value)}
                        onBlur={() =>
                          setInlineCkDrafts((prev) => {
                            if (!(row.itemCode in prev)) return prev;
                            const next = { ...prev };
                            delete next[row.itemCode];
                            return next;
                          })
                        }
                        aria-label={`Chiết khấu kho ${row.shortName}`}
                        className="erp-input erp-mono w-24 min-w-[96px] px-2.5 text-right font-semibold tabular-nums"
                        title="Điều chỉnh chiết khấu kho hiện tại (tự động đồng bộ sau 800ms)"
                      />
                      <span className="text-[11px] font-semibold text-[var(--mute)]">đ</span>
                    </div>
                    <div className="text-[11px] erp-mono text-[var(--mute)]">
                      vs chuẩn: {row.bestCk >= 1000 ? '+' : ''}{row.bestCk - 1000} đ
                    </div>
                  </div>
                </td>

                <td>
                  <div className="flex flex-col items-start gap-0.5">
                    <Badge
                      tone={
                        row.analysis.signal_badge.color === 'emerald'
                          ? 'ok'
                          : row.analysis.signal_badge.color === 'amber'
                          ? 'fuel'
                          : row.analysis.signal_badge.color === 'rose'
                          ? 'flame'
                          : row.analysis.signal_badge.color === 'blue'
                          ? 'teal'
                          : 'neutral'
                      }
                      variant="soft"
                    >
                      {row.analysis.signal_badge.label}
                    </Badge>
                    <span className="text-[11px] text-[var(--mute)]">{row.analysis.supplier_trend}</span>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </DataTableShell>

      {/* KHỐI 2: TRUNG TÂM QUYẾT ĐỊNH & ĐỀ XUẤT NHẬP HÀNG BỒN TRẠM */}
      <DataTableShell>
        <div className="px-4 py-3 border-b border-[var(--line)] bg-[var(--surface)] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="text-[12px] font-semibold text-[var(--mute)]">Trạm xăng:</span>
              <select
                value={selectedStationFilter}
                onChange={(e) => setSelectedStationFilter(e.target.value)}
                aria-label="Lọc bồn theo trạm"
                className="erp-input cursor-pointer"
              >
                <option value="ALL">Toàn hệ thống (Tất cả bồn)</option>
                {(Array.isArray(stations) ? stations : []).map((st) => (
                  <option key={st.id} value={st.station_code || st.code}>
                    {st.station_code || st.code} — {st.station_name || st.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="soft-segmented">
              <button
                type="button"
                onClick={() => setMarketFreightMode('NORMAL')}
                className={`soft-segmented-btn cursor-pointer ${
                  freightMode === 'NORMAL' ? 'soft-segmented-btn-active' : ''
                }`}
              >
                Cước ngày thường (110–170đ)
              </button>
              <button
                type="button"
                onClick={() => setMarketFreightMode('PEAK')}
                className={`soft-segmented-btn cursor-pointer ${
                  freightMode === 'PEAK' ? 'bg-[var(--fuel)] text-[var(--ink)] font-semibold' : ''
                }`}
              >
                Cước cao điểm (180–250đ)
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[12px] text-[var(--mute)]">
            <Badge tone="ok" variant="dot">Ôm bồn trước T5</Badge>
            <Badge tone="fuel" variant="dot">Xả cạn chờ sau T5</Badge>
            <Badge tone="flame" variant="dot">Nguy cơ đứt hàng</Badge>
          </div>
        </div>

        <table className="erp-table">
          <thead>
            <tr>
              <th>Bồn / Trạm & Mặt hàng</th>
              <th>Tồn hiện tại & Tốc độ bán</th>
              <th>NCC & Kho tối ưu</th>
              <th className="num">CK kho (đ/L)</th>
              <th className="num">Cước VC (đ/L)</th>
              <th className="num">CK ròng về bồn</th>
              <th className="num">ΔP dự báo T5</th>
              <th className="num">CK ròng sau T5</th>
              <th className="num">Lợi thế trước T5</th>
              <th>Đề xuất</th>
              <th className="text-right">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {tankDecisionRows.map((row) => {
              const {
                tank,
                fuelItem,
                burn,
                effectiveDeltaP,
                quotesPrediction,
                effectiveFreight,
                effectiveNetDiscount,
                effectiveExpectedPostThuNetCk,
                decision,
              } = row;

              const fillPct = Math.min(100, Math.max(0, Number(burn.fillPercentage || 0)));
              const barColor = burn.isDryRisk
                ? 'bg-[var(--flame)]'
                : fillPct < 40
                ? 'bg-[var(--fuel)]'
                : 'bg-[var(--teal)]';
              const actionTone =
                decision.action === 'BUY_NOW' || String(decision.actionLabel || '').includes('Ôm')
                  ? 'ok'
                  : burn.isDryRisk || String(decision.actionLabel || '').includes('Đứt')
                  ? 'flame'
                  : 'fuel';

              return (
                <tr key={tank.id}>
                  <td>
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-[var(--ink)]">{tank.tank_name || tank.tank_code}</span>
                        <span className="erp-mono text-[11px] px-1.5 py-0.5 rounded-[var(--radius-sm)] bg-[var(--surface-muted)] text-[var(--ink-2)]">
                          {tank.station_code || tank.station_id}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--mute)] font-medium">{fuelItem.fuel_name}</div>
                    </div>
                  </td>

                  <td className="min-w-[170px]">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2 erp-mono text-[11px] tabular-nums">
                        <span>
                          <b>{formatNumber(burn.currentStock)}</b> / {formatNumber(burn.safeCapacity)} L
                        </span>
                        <span className="text-[var(--mute)]">{burn.fillPercentage}%</span>
                      </div>
                      <div className="w-full h-[6px] bg-[var(--surface-muted)] border border-[var(--line)] rounded-[var(--radius-sm)] overflow-hidden">
                        <div className={`h-full ${barColor}`} style={{ width: `${fillPct}%` }} />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[var(--mute)] tabular-nums">
                        <span>Bán: <b>{formatNumber(burn.avgDailySales7d)}</b> L/ngày</span>
                        <span className={burn.isDryRisk ? 'text-[var(--flame)] font-semibold' : ''}>
                          Còn: <b>{burn.daysOfSupply}</b> ngày
                        </span>
                      </div>
                      {burn.isDryRisk && (
                        <Badge tone="flame" variant="soft">
                          Cạn lúc 15:00 T5 ({formatNumber(burn.projectedStockAtThu15h)} L)
                        </Badge>
                      )}
                    </div>
                  </td>

                  <td>
                    <div className="font-semibold text-[var(--ink)] max-w-[150px] truncate" title={quotesPrediction.bestQuote.supplier_name}>
                      {quotesPrediction.bestQuote.supplier_name}
                    </div>
                    <div className="text-[11px] text-[var(--mute)] inline-flex items-center gap-1">
                      <i className="ph ph-warehouse text-[12px]" aria-hidden="true" />
                      {quotesPrediction.bestQuote.depot_name}
                    </div>
                  </td>

                  <td className="num font-semibold">{formatNumber(quotesPrediction.bestQuote.warehouse_ck)}</td>

                  <td className="num">
                    <input
                      type="number"
                      min="50"
                      max="500"
                      step="10"
                      value={effectiveFreight}
                      onChange={(e) => {
                        const val = Number(e.target.value || 0);
                        setInlineFreights((prev) => ({ ...prev, [tank.id]: val }));
                      }}
                      className="erp-input erp-mono w-16 text-right font-semibold tabular-nums"
                      title="Chỉnh sửa cước vận chuyển (đ/L) cho bồn này"
                    />
                  </td>

                  <td className="num font-semibold text-[var(--ok)]">
                    {formatNumber(effectiveNetDiscount)} đ
                  </td>

                  <td className="num">
                    <input
                      type="number"
                      step="50"
                      value={effectiveDeltaP}
                      onChange={(e) => {
                        const val = Number(e.target.value || 0);
                        setLocalDeltaPOverrides((prev) => ({ ...prev, [tank.id]: val }));
                      }}
                      className={`erp-input erp-mono w-24 min-w-[96px] px-2.5 text-right font-semibold tabular-nums ${
                        effectiveDeltaP > 0
                          ? 'border-[var(--flame)] text-[var(--flame)]'
                          : effectiveDeltaP < 0
                          ? 'border-[var(--ok)] text-[var(--ok)]'
                          : ''
                      }`}
                      title="Nhập mức tăng/giảm dự báo (đ/L)"
                    />
                  </td>

                  <td className="num text-[var(--ink-2)]">
                    {formatNumber(effectiveExpectedPostThuNetCk)} đ
                  </td>

                  <td className="num">
                    <div
                      className={`erp-mono font-semibold tabular-nums ${
                        decision.netAdvantagePerLiter > 0
                          ? 'text-[var(--ok)]'
                          : decision.netAdvantagePerLiter < 0
                          ? 'text-[var(--flame)]'
                          : 'text-[var(--ink-2)]'
                      }`}
                    >
                      {decision.netAdvantagePerLiter > 0 ? '+' : ''}
                      {formatNumber(decision.netAdvantagePerLiter)} đ/L
                    </div>
                    <div className="text-[11px] erp-mono text-[var(--mute)] tabular-nums">
                      20K: {decision.totalPayoff20kTruck > 0 ? '+' : ''}{formatVND(decision.totalPayoff20kTruck)}
                    </div>
                  </td>

                  <td>
                    <Badge tone={actionTone} variant="soft">
                      {decision.actionLabel}
                    </Badge>
                  </td>

                  <td className="text-right whitespace-nowrap">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setOrderModalTank(row);
                        setOrderTruckVolume(Math.min(20000, burn.emptySpaceSafe));
                      }}
                    >
                      Lập lệnh
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </DataTableShell>

      {/* KHỐI 3: DÁN ZALO 1-CHẠM (5 COLS) & BIỂU ĐỒ XU HƯỚNG (7 COLS) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-[16px]">
        {/* Cột Trái (5 cols): Zalo 1-Touch Parser & Live Net Ranking */}
        <div className="lg:col-span-5 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-[16px] space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-[var(--line)]">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-[var(--radius-md)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center shrink-0">
                <i className="ph ph-chat-teardrop-text text-[16px]" aria-hidden="true" />
              </div>
              <h3 className="erp-card-title">
                Bóc tách báo giá Zalo & Xếp hạng NCC
              </h3>
            </div>
            <span className="text-[11px] font-semibold text-[var(--mute)]">1-Chạm Regex</span>
          </div>

          <div className="space-y-2">
            <textarea
              rows="3"
              value={zaloText}
              onChange={(e) => setZaloText(e.target.value)}
              placeholder="Dán tin nhắn Zalo buổi sáng vào đây... VD: SP CÁT LÁI 20/11: 95-III: 1120, E5: 1050, DO 0.05S: 1080, DO 0.001S: 1150."
              className="w-full p-2.5 bg-[var(--surface-muted)] border border-[var(--line)] rounded-[var(--radius-md)] text-[12px] erp-mono text-[var(--ink)] focus:bg-[var(--surface)] focus:border-[var(--teal)] outline-none"
            />
            <div className="flex items-center justify-between gap-2">
              <Button variant="secondary" size="md" icon="ph-magic-wand" onClick={handleParseZaloMessage}>
                Tự bóc tách
              </Button>
              <Button variant="secondary" size="md" icon="ph-floppy-disk" onClick={handleSaveParsedQuote}>
                Lưu & Xếp hạng
              </Button>
            </div>
            {zaloParseBanner && (
              <p className="text-[12px] font-medium text-[var(--ok)] bg-[var(--ok-soft)] p-2 rounded-[var(--radius-md)] border border-[var(--line)]">
                {zaloParseBanner}
              </p>
            )}
          </div>

          <div className="p-3 bg-[var(--surface-muted)] rounded-[var(--radius-md)] border border-[var(--line)] space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="erp-label block mb-1">Thương nhân / NCC</label>
                <input
                  type="text"
                  value={parsedQuoteForm.supplier_name}
                  onChange={(e) => setParsedQuoteForm((p) => ({ ...p, supplier_name: e.target.value }))}
                  className="erp-input w-full font-semibold"
                />
              </div>
              <div>
                <label className="erp-label block mb-1">Kho xuất & Cước (đ/L)</label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={parsedQuoteForm.depot_name}
                    onChange={(e) => setParsedQuoteForm((p) => ({ ...p, depot_name: e.target.value }))}
                    className="erp-input w-2/3"
                  />
                  <input
                    type="number"
                    value={parsedQuoteForm.freight_fee}
                    onChange={(e) => setParsedQuoteForm((p) => ({ ...p, freight_fee: Number(e.target.value || 0) }))}
                    className="erp-input erp-mono w-1/3 text-right font-semibold tabular-nums"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-1.5 pt-2 border-t border-[var(--line)] text-center">
              <div>
                <span className="text-[11px] text-[var(--teal)] font-semibold block mb-1">E10 RON 95-III</span>
                <input
                  type="number"
                  value={parsedQuoteForm.discounts.RON95_III}
                  onChange={(e) => setParsedQuoteForm((p) => ({
                    ...p,
                    discounts: { ...p.discounts, RON95_III: Number(e.target.value || 0) },
                  }))}
                  className="erp-input erp-mono w-full text-center font-semibold tabular-nums"
                />
              </div>
              <div>
                <span className="text-[11px] text-[var(--ok)] font-semibold block mb-1">E10 RON 95-V</span>
                <input
                  type="number"
                  value={parsedQuoteForm.discounts.RON95_V ?? 0}
                  onChange={(e) => setParsedQuoteForm((p) => ({
                    ...p,
                    discounts: { ...p.discounts, RON95_V: Number(e.target.value || 0) },
                  }))}
                  className="erp-input erp-mono w-full text-center font-semibold tabular-nums"
                />
              </div>
              <div>
                <span className="text-[11px] text-[var(--ink-2)] font-semibold block mb-1">DO 0.05S</span>
                <input
                  type="number"
                  value={parsedQuoteForm.discounts.DO_005S}
                  onChange={(e) => setParsedQuoteForm((p) => ({
                    ...p,
                    discounts: { ...p.discounts, DO_005S: Number(e.target.value || 0) },
                  }))}
                  className="erp-input erp-mono w-full text-center font-semibold tabular-nums"
                />
              </div>
              <div>
                <span className="text-[11px] text-[var(--ink)] font-semibold block mb-1">DO 0,001S</span>
                <input
                  type="number"
                  value={parsedQuoteForm.discounts.DO_0001S}
                  onChange={(e) => setParsedQuoteForm((p) => ({
                    ...p,
                    discounts: { ...p.discounts, DO_0001S: Number(e.target.value || 0) },
                  }))}
                  className="erp-input erp-mono w-full text-center font-semibold tabular-nums"
                />
              </div>
            </div>
          </div>

          <div className="space-y-2 pt-2 border-t border-[var(--line)]">
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-semibold text-[var(--ink)]">
                Top báo giá ròng ({STANDARD_FUELS[chartFuelTab]?.short_name})
              </span>
              <span className="text-[11px] text-[var(--mute)] erp-mono">CK ròng = CK kho - Cước</span>
            </div>

            <DataTableShell>
              <table className="erp-table">
                <thead>
                  <tr>
                    <th>Hạng</th>
                    <th>Thương nhân / Kho</th>
                    <th className="num">CK kho</th>
                    <th className="num">Cước</th>
                    <th className="num">CK ròng</th>
                  </tr>
                </thead>
                <tbody>
                  {rankedQuotesToday.slice(0, 4).map((q) => (
                    <tr key={q.id}>
                      <td>
                        <Badge tone={q.rank === 1 ? 'fuel' : 'neutral'} variant="soft">
                          #{q.rank}
                        </Badge>
                      </td>
                      <td>
                        <div className="font-semibold text-[var(--ink)] truncate max-w-[130px]">{q.supplier_name}</div>
                        <div className="text-[11px] text-[var(--mute)]">{q.depot_name}</div>
                      </td>
                      <td className="num">{formatNumber(q.grossCk)}</td>
                      <td className="num text-[var(--mute)]">-{formatNumber(q.freight)}</td>
                      <td className="num font-semibold text-[var(--ok)]">
                        {formatNumber(q.netCk)} đ
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableShell>
            <p className="text-[11px] text-[var(--mute)]">
              Ví dụ: Kho Cát Lái (CK 1.120 - cước 120 = 1.000đ) xếp <b>trên</b> Kho Nhà Bè (CK 1.200 - cước 230 = 970đ).
            </p>
          </div>
        </div>

        {/* Cột Phải (7 cols): Recharts Trend & Post-Thursday Projection Zone */}
        <div className="lg:col-span-7 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-[16px] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--line)]">
            <h3 className="erp-card-title flex items-center gap-2">
              <i className="ph ph-chart-line-up text-[var(--teal)] text-[16px]" aria-hidden="true" />
              <span>Diễn biến & Dự phóng chiết khấu sau 15:00 Thứ Năm</span>
            </h3>

            <div className="soft-segmented">
              {[
                { key: 'RON95_III', label: 'E10 RON 95-III' },
                { key: 'RON95_V', label: 'E10 RON 95-V' },
                { key: 'DO_005S', label: 'DO 0,05S' },
                { key: 'DO_0001S', label: 'DO 0,001S' },
              ].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setChartFuelTab(t.key)}
                  className={`soft-segmented-btn cursor-pointer ${
                    chartFuelTab === t.key ? 'soft-segmented-btn-active' : ''
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="w-full h-[320px]">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={{ top: 15, right: 25, left: 0, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E3EAE8" vertical={false} />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#5F7079' }} axisLine={{ stroke: '#D5DEDC' }} />
                <YAxis
                  domain={['auto', 'auto']}
                  tick={{ fontSize: 11, fill: '#5F7079' }}
                  axisLine={{ stroke: '#D5DEDC' }}
                  unit=" đ"
                />
                <Tooltip
                  formatter={(val, name) => [
                    `${formatNumber(val)} đ/L`,
                    name === 'grossCk' ? 'Chiết khấu kho' : 'Chiết khấu ròng về bồn',
                  ]}
                  labelFormatter={(lbl) => `Kỳ: ${lbl}`}
                  contentStyle={{
                    backgroundColor: '#ffffff',
                    borderColor: '#D5DEDC',
                    borderRadius: '6px',
                    fontSize: '12px',
                    boxShadow: 'none',
                  }}
                />
                <Legend
                  wrapperStyle={{ fontSize: '11px', paddingTop: '10px' }}
                  formatter={(val) => (val === 'grossCk' ? 'CK kho đầu mối (Gross)' : 'CK ròng về bồn (Net)')}
                />
                <ReferenceLine
                  x="T5 (Hiện tại)"
                  stroke="#D9480F"
                  strokeDasharray="4 4"
                  label={{
                    value: '15:00 T5 (Đổi giá)',
                    position: 'insideTopLeft',
                    fill: '#D9480F',
                    fontSize: 11,
                    fontWeight: 'bold',
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="grossCk"
                  name="grossCk"
                  stroke="#0F5C63"
                  strokeWidth={2}
                  dot={{ r: 3.5, fill: '#0F5C63' }}
                  activeDot={{ r: 5 }}
                />
                <Line
                  type="monotone"
                  dataKey="netCk"
                  name="netCk"
                  stroke="#E9A23B"
                  strokeWidth={2}
                  dot={{ r: 3.5, fill: '#E9A23B' }}
                  activeDot={{ r: 5 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>

          <div className="p-3 bg-[var(--surface-muted)] rounded-[var(--radius-md)] border border-[var(--line)] flex flex-wrap items-center justify-between text-[12px] text-[var(--ink-2)] gap-2">
            <span>
              Hệ số co giãn chiết khấu:{' '}
              <b className="text-[var(--ink)]">
                {(activeGcs?.effectiveDeltaPByFuel?.[chartFuelTab] ?? marketIntelCache?.forecast?.[chartFuelTab]?.predictedDelta ?? 0) > 0
                  ? 'Giá tăng → Chiết khấu dự kiến co hẹp (-40% ΔP)'
                  : 'Giá giảm → Chiết khấu dự kiến nới rộng (+45% ΔP)'}
              </b>
            </span>
            <span className="font-semibold text-[var(--teal)]">
              Cập nhật chu kỳ Thứ Năm hàng tuần
            </span>
          </div>
        </div>
      </div>

      {/* KHỐI 4: TIN TỨC THỊ TRƯỜNG NĂNG LƯỢNG */}
      <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-[16px] space-y-4">
        <div className="flex items-center justify-between pb-3 border-b border-[var(--line)]">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-[var(--radius-md)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center shrink-0">
              <i className="ph ph-newspaper text-[16px]" aria-hidden="true" />
            </div>
            <h3 className="erp-card-title">Bản tin năng lượng & Tác động điều hành</h3>
          </div>
          <span className="text-[11px] font-semibold text-[var(--mute)]">
            Nguồn: Bộ Công Thương, Platts & VCB
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {(marketIntelCache?.energyNews || []).map((news) => {
            const isIncrease = news.impact === 'INCREASE' || news.impact === 'BULLISH';
            const isDecrease = news.impact === 'DECREASE' || news.impact === 'BEARISH';

            return (
              <div
                key={news.id}
                className="p-4 rounded-[var(--radius-md)] border border-[var(--line)] bg-[var(--surface-muted)] space-y-2.5 flex flex-col justify-between"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Badge
                      tone={isIncrease ? 'flame' : isDecrease ? 'teal' : 'neutral'}
                      variant="soft"
                    >
                      {news.impactLabel || (isIncrease ? 'Tác động tăng' : isDecrease ? 'Tác động giảm' : 'Trung tính')}
                    </Badge>
                    <span className="text-[11px] text-[var(--mute)] erp-mono">
                      {news.publishedAt?.slice(5, 16) || news.time || 'Hôm nay'}
                    </span>
                  </div>
                  <h4 className="text-[13px] font-semibold text-[var(--ink)] leading-5">
                    {news.title}
                  </h4>
                  <p className="text-[12px] text-[var(--ink-2)] line-clamp-3 leading-5">
                    {news.summary}
                  </p>
                </div>

                <div className="pt-2 border-t border-[var(--line)] flex items-center justify-between text-[11px] text-[var(--mute)]">
                  <span className="truncate max-w-[180px] font-medium">{news.source}</span>
                  <span className="text-[var(--teal)] font-semibold">Chi tiết</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* MODAL LẬP LỆNH NHẬP HÀNG NHANH */}
      {orderModalTank && (
        <div className="fixed inset-0 bg-[#12232B]/40 flex items-center justify-center z-50 p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-lg w-full border border-[var(--line)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-[var(--radius-md)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center shrink-0">
                  <i className="ph ph-truck text-[16px]" aria-hidden="true" />
                </div>
                <div>
                  <h3 className="erp-card-title">Lập lệnh nhập xăng dầu bồn trạm</h3>
                  <span className="text-[11px] text-[var(--mute)]">
                    {orderModalTank.tank.tank_name} · {orderModalTank.fuelItem.fuel_name}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOrderModalTank(null)}
                aria-label="Đóng hộp thoại lập lệnh nhập"
                className="w-8 h-8 rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--ink)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" aria-hidden="true" />
              </button>
            </div>

            {orderModalSuccess ? (
              <div className="m-4 p-4 bg-[var(--ok-soft)] border border-[var(--line)] rounded-[var(--radius-md)] text-[var(--ok)] text-[13px] font-medium text-center space-y-1">
                <i className="ph ph-check-circle text-[24px] block mx-auto" aria-hidden="true" />
                <span>{orderModalSuccess}</span>
              </div>
            ) : (
              <div className="p-4 space-y-4 text-[13px]">
                <div className="p-3 bg-[var(--surface-muted)] rounded-[var(--radius-md)] space-y-1.5 border border-[var(--line)]">
                  <div className="flex justify-between">
                    <span className="text-[var(--mute)]">Nhà cung cấp đề xuất:</span>
                    <b className="text-[var(--ink)]">{orderModalTank.quotesPrediction.bestQuote.supplier_name}</b>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--mute)]">Kho xuất & Cước VC:</span>
                    <span className="text-[var(--ink)]">
                      {orderModalTank.quotesPrediction.bestQuote.depot_name} (<b>{orderModalTank.effectiveFreight} đ/L</b>)
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--mute)]">Chiết khấu ròng về bồn:</span>
                    <b className="text-[var(--ok)] erp-mono tabular-nums">{formatNumber(orderModalTank.effectiveNetDiscount)} đ/L</b>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--mute)]">Dung tích bồn an toàn còn trống:</span>
                    <b className="text-[var(--ink)] erp-mono tabular-nums">{formatNumber(orderModalTank.burn.emptySpaceSafe)} L</b>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="erp-label block">Khối lượng đề xuất nhập</label>
                  <div className="grid grid-cols-4 gap-2 erp-mono text-center">
                    {[10000, 16000, 20000].map((vol) => (
                      <button
                        key={vol}
                        type="button"
                        onClick={() => setOrderTruckVolume(vol)}
                        className={`h-[34px] px-1 rounded-[var(--radius-md)] border text-[12px] font-semibold cursor-pointer ${
                          orderTruckVolume === vol
                            ? 'bg-[var(--teal-soft)] text-[var(--teal)] border-[var(--teal)]'
                            : 'bg-[var(--surface)] text-[var(--ink-2)] border-[var(--line)]'
                        }`}
                      >
                        Xe {vol / 1000}K L
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setOrderTruckVolume(orderModalTank.burn.emptySpaceSafe)}
                      className={`h-[34px] px-1 rounded-[var(--radius-md)] border text-[12px] font-semibold cursor-pointer ${
                        orderTruckVolume === orderModalTank.burn.emptySpaceSafe
                          ? 'bg-[var(--teal-soft)] text-[var(--teal)] border-[var(--teal)]'
                          : 'bg-[var(--surface)] text-[var(--ink-2)] border-[var(--line)]'
                      }`}
                    >
                      Bơm đầy ({Math.round(orderModalTank.burn.emptySpaceSafe / 1000)}K)
                    </button>
                  </div>
                </div>

                <div className="p-3 bg-[var(--teal-soft)] rounded-[var(--radius-md)] border border-[var(--line)] space-y-1 erp-mono tabular-nums">
                  <div className="flex justify-between text-[var(--ink-2)]">
                    <span>Tổng tiền chiết khấu:</span>
                    <b className="text-[var(--ok)]">+{formatVND(orderTruckVolume * orderModalTank.effectiveNetDiscount)}</b>
                  </div>
                  <div className="flex justify-between text-[var(--ink-2)]">
                    <span>Lợi thế so với sau T5:</span>
                    <b className={orderModalTank.decision.netAdvantagePerLiter >= 0 ? 'text-[var(--ok)]' : 'text-[var(--flame)]'}>
                      {orderModalTank.decision.netAdvantagePerLiter >= 0 ? '+' : ''}
                      {formatVND(orderTruckVolume * orderModalTank.decision.netAdvantagePerLiter)}
                    </b>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-3 border-t border-[var(--line)]">
                  <Button variant="secondary" size="lg" onClick={() => setOrderModalTank(null)}>
                    Hủy bỏ
                  </Button>
                  <button
                    type="button"
                    onClick={handleConfirmOrder}
                    className="h-[40px] px-4 rounded-[var(--radius-md)] bg-[var(--teal)] hover:bg-[var(--teal-hover)] text-white text-[13px] font-semibold cursor-pointer"
                  >
                    Xác nhận & Chuyển duyệt nhập
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL: DÁN ẢNH BẢN TIN GCS */}
      {isGcsModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#12232B]/40 flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--line)] bg-[var(--surface-muted)]">
              <div className="flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-[var(--radius-md)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center shrink-0">
                  <i className="ph ph-image text-[16px]" aria-hidden="true" />
                </span>
                <div>
                  <h3 className="erp-card-title">
                    Dán ảnh Bản tin GCS & Đối nghịch đầu mối (Zalo / OCR Vision)
                  </h3>
                  <p className="text-[11px] text-[var(--mute)]">
                    Bấm Ctrl+V để dán ảnh Zalo hoặc chọn file ảnh bảng tin MOPS thị trường
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsGcsModalOpen(false)}
                aria-label="Đóng hộp thoại bản tin GCS"
                className="w-8 h-8 rounded-[var(--radius-md)] flex items-center justify-center text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <div className="lg:col-span-5 space-y-3">
                  <div className="text-[13px] font-semibold text-[var(--ink)] flex items-center justify-between">
                    <span>1. Ảnh bản tin (Zalo / Ảnh chụp)</span>
                    {gcsImagePreview && (
                      <button
                        type="button"
                        onClick={() => {
                          setGcsImagePreview(null);
                          setLastGcsImageSource(null);
                          setGcsParseStatus('IDLE');
                          setGcsParseMessage('');
                        }}
                        className="text-[var(--flame)] hover:underline text-[11px] font-semibold cursor-pointer"
                      >
                        Xóa ảnh
                      </button>
                    )}
                  </div>

                  {gcsImagePreview ? (
                    <div className="space-y-2">
                      <div className="rounded-[var(--radius-md)] border border-[var(--line)] overflow-hidden bg-[var(--surface-muted)] max-h-72 flex items-center justify-center">
                        <img
                          src={gcsImagePreview}
                          alt="Bản tin GCS Zalo"
                          className="max-h-72 w-full object-contain"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={handleRescanGcsImage}
                          disabled={isParsingGcsImage}
                          className={`w-full h-[32px] rounded-[var(--radius-md)] text-[12px] font-semibold flex items-center justify-center gap-1.5 border ${
                            isParsingGcsImage
                              ? 'bg-[var(--surface-muted)] border-[var(--line)] text-[var(--mute)] cursor-not-allowed opacity-70'
                              : 'bg-[var(--teal-soft)] border-[var(--line)] hover:border-[var(--teal)] text-[var(--teal)] cursor-pointer'
                          }`}
                        >
                          <i className={`ph ${isParsingGcsImage ? 'ph-spinner animate-spin' : 'ph-sparkle'} text-[14px]`} aria-hidden="true" />
                          <span>Quét lại bằng AI</span>
                        </button>
                        <label
                          htmlFor="gcs-image-input-change"
                          className="w-full h-[32px] bg-[var(--surface-muted)] border border-[var(--line)] hover:border-[var(--line-strong)] text-[var(--ink)] rounded-[var(--radius-md)] text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <i className="ph ph-arrows-clockwise text-[14px]" aria-hidden="true" />
                          <span>Đổi ảnh khác (Ctrl+V)</span>
                        </label>
                      </div>
                      <input
                        type="file"
                        accept="image/*"
                        id="gcs-image-input-change"
                        onChange={(e) => e.target.files?.[0] && processUploadedGcsImage(e.target.files[0])}
                        className="hidden"
                      />
                    </div>
                  ) : (
                    <div>
                      <label
                        htmlFor="gcs-image-input"
                        className="border border-dashed border-[var(--line-strong)] hover:border-[var(--teal)] bg-[var(--surface-muted)] rounded-[var(--radius-md)] p-6 text-center space-y-2 cursor-pointer flex flex-col items-center justify-center min-h-[200px]"
                      >
                        <div className="w-10 h-10 rounded-[var(--radius-md)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center">
                          <i className="ph ph-file-arrow-up text-[20px]" aria-hidden="true" />
                        </div>
                        <div className="font-semibold text-[var(--ink)] text-[13px]">
                          Nhấn <kbd className="px-1.5 py-0.5 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-sm)] erp-mono text-[11px]">Ctrl + V</kbd> để dán ảnh Zalo
                        </div>
                        <div className="text-[11px] text-[var(--mute)]">
                          hoặc nhấp vào đây để chọn ảnh từ máy / điện thoại
                        </div>
                      </label>
                      <input
                        type="file"
                        accept="image/*"
                        id="gcs-image-input"
                        onChange={(e) => e.target.files?.[0] && processUploadedGcsImage(e.target.files[0])}
                        className="hidden"
                      />
                    </div>
                  )}

                  <Button variant="secondary" size="md" icon="ph-lightning" className="w-full" onClick={handleLoadSampleGcs}>
                    Nạp mẫu bản tin chuẩn 17/11 (Không cần ảnh)
                  </Button>

                  {isParsingGcsImage && (
                    <div className="p-3 bg-[var(--teal-soft)] border border-[var(--line)] rounded-[var(--radius-md)] flex items-center gap-2 text-[12px] font-medium text-[var(--teal)]">
                      <i className="ph ph-spinner animate-spin text-[16px] shrink-0" aria-hidden="true" />
                      <span>Đang quét ảnh bản tin bằng Gemini Vision...</span>
                    </div>
                  )}

                  {gcsParseMessage && !isParsingGcsImage && (
                    <div
                      className={`p-2.5 border rounded-[var(--radius-md)] text-[12px] leading-5 flex items-start gap-2 ${
                        gcsParseStatus === 'SUCCESS'
                          ? 'bg-[var(--ok-soft)] border-[var(--ok)] text-[var(--ok)] font-medium'
                          : gcsParseStatus === 'ERROR'
                          ? 'bg-[var(--flame-soft)] border-[var(--flame)] text-[var(--flame)] font-medium'
                          : 'bg-[var(--surface-muted)] border-[var(--line)] text-[var(--ink-2)]'
                      }`}
                    >
                      <i
                        className={`ph ${
                          gcsParseStatus === 'SUCCESS'
                            ? 'ph-check-circle'
                            : gcsParseStatus === 'ERROR'
                            ? 'ph-warning-circle'
                            : 'ph-info'
                        } text-[16px] shrink-0 mt-0.5`}
                        aria-hidden="true"
                      />
                      <span className="break-words">{gcsParseMessage}</span>
                    </div>
                  )}

                  <div className="border border-[var(--line)] rounded-[var(--radius-md)] p-2.5 bg-[var(--surface-muted)] text-[11px] leading-4 text-[var(--mute)]">
                    Nhận diện ảnh tự động (OCR Vision) xử lý qua Supabase Edge Function phía máy chủ (`ai-market-proxy`), không lưu khóa API trên trình duyệt.
                  </div>
                </div>

                <div className="lg:col-span-7 space-y-4">
                  <div className="text-[13px] font-semibold text-[var(--ink)] flex items-center justify-between">
                    <span>2. Số liệu bóc tách (đối chiếu và chỉnh tay)</span>
                    <span className="text-[11px] text-[var(--mute)] font-normal">Định dạng MOPS & GCS</span>
                  </div>

                  <div className="grid grid-cols-2 gap-3 bg-[var(--surface-muted)] border border-[var(--line)] rounded-[var(--radius-md)] p-3">
                    <div>
                      <label className="erp-label block mb-1">Ngày cập nhật MOPS</label>
                      <input
                        type="date"
                        value={gcsFormState.bulletin_date || '2026-11-17'}
                        onChange={(e) =>
                          setGcsFormState((prev) => ({ ...prev, bulletin_date: e.target.value }))
                        }
                        className="erp-input erp-mono w-full font-semibold"
                      />
                    </div>
                    <div>
                      <label className="erp-label block mb-1">Kỳ điều hành 15:00 Thứ Năm</label>
                      <input
                        type="date"
                        value={gcsFormState.forecast_thu_date || effectiveGcsPeriodDate}
                        onChange={(e) =>
                          setGcsFormState((prev) => ({ ...prev, forecast_thu_date: e.target.value }))
                        }
                        className="erp-input erp-mono w-full font-semibold"
                      />
                    </div>
                  </div>

                  <div className="bg-[var(--surface-muted)] border border-[var(--line)] rounded-[var(--radius-md)] p-3 space-y-2">
                    <div className="erp-label">Chỉ số MOPS & Tỷ giá VCB</div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      <div className="min-w-0">
                        <div className="text-[11px] text-[var(--mute)] font-medium min-h-[18px] mb-1 flex items-center">
                          MG95 ($)
                        </div>
                        <input
                          type="number"
                          step="0.1"
                          value={gcsFormState.mops?.mg95?.price ?? 98.86}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setGcsFormState((prev) => ({
                              ...prev,
                              mops: { ...prev.mops, mg95: { ...prev.mops?.mg95, price: val } },
                            }));
                          }}
                          className="erp-input erp-mono w-full min-w-0 font-semibold tabular-nums"
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="text-[11px] text-[var(--mute)] font-medium min-h-[18px] mb-1 flex items-center">
                          MG92 ($)
                        </div>
                        <input
                          type="number"
                          step="0.1"
                          value={gcsFormState.mops?.mg92?.price ?? 96.6}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setGcsFormState((prev) => ({
                              ...prev,
                              mops: { ...prev.mops, mg92: { ...prev.mops?.mg92, price: val } },
                            }));
                          }}
                          className="erp-input erp-mono w-full min-w-0 font-semibold tabular-nums"
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="text-[11px] text-[var(--mute)] font-medium min-h-[18px] mb-1 flex items-center">
                          DO 500ppm
                        </div>
                        <input
                          type="number"
                          step="0.1"
                          value={gcsFormState.mops?.do_500ppm?.price ?? 142.73}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setGcsFormState((prev) => ({
                              ...prev,
                              mops: { ...prev.mops, do_500ppm: { ...prev.mops?.do_500ppm, price: val } },
                            }));
                          }}
                          className="erp-input erp-mono w-full min-w-0 font-semibold tabular-nums"
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="text-[11px] text-[var(--mute)] font-medium min-h-[18px] mb-1 flex items-center">
                          DO 10ppm
                        </div>
                        <input
                          type="number"
                          step="0.1"
                          value={gcsFormState.mops?.do_10ppm?.price ?? 143.52}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setGcsFormState((prev) => ({
                              ...prev,
                              mops: { ...prev.mops, do_10ppm: { ...prev.mops?.do_10ppm, price: val } },
                            }));
                          }}
                          className="erp-input erp-mono w-full min-w-0 font-semibold tabular-nums"
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="text-[11px] text-[var(--mute)] font-medium min-h-[18px] mb-1 flex items-center justify-between gap-1">
                          <span className="truncate">VCB Bán (đ)</span>
                          {gcsFormState.isVcbManualOverride ? (
                            activeTickers?.usdVnd?.price > 0 ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setGcsFormState((prev) => ({
                                    ...prev,
                                    isVcbManualOverride: false,
                                    mops: {
                                      ...prev.mops,
                                      vcb_sell: {
                                        price: activeTickers.usdVnd.price,
                                        change: activeTickers.usdVnd.change24hVnd || 0,
                                      },
                                    },
                                  }));
                                }}
                                className="text-[11px] text-[var(--teal)] font-semibold hover:underline cursor-pointer shrink-0 whitespace-nowrap"
                              >
                                Dùng Live
                              </button>
                            ) : (
                              <span className="text-[11px] text-[var(--fuel)] font-semibold shrink-0 whitespace-nowrap">Nhập tay</span>
                            )
                          ) : (
                            <span className="text-[11px] text-[var(--teal)] font-semibold shrink-0 whitespace-nowrap">Live</span>
                          )}
                        </div>
                        <input
                          type="number"
                          step="10"
                          value={gcsFormState.mops?.vcb_sell?.price ?? 25900}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setGcsFormState((prev) => ({
                              ...prev,
                              isVcbManualOverride: true,
                              mops: { ...prev.mops, vcb_sell: { ...prev.mops?.vcb_sell, price: val } },
                            }));
                          }}
                          className="erp-input erp-mono w-full min-w-0 font-semibold tabular-nums"
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="text-[11px] text-[var(--mute)] font-medium min-h-[18px] mb-1 flex items-center">
                          E100 (đ)
                        </div>
                        <input
                          type="number"
                          step="100"
                          value={gcsFormState.mops?.e100_price ?? 17381}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setGcsFormState((prev) => ({
                              ...prev,
                              mops: { ...prev.mops, e100_price: val },
                            }));
                          }}
                          className="erp-input erp-mono w-full min-w-0 font-semibold tabular-nums"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="border border-[var(--line)] rounded-[var(--radius-md)] overflow-hidden">
                    <div className="bg-[var(--surface-muted)] px-3 py-2 border-b border-[var(--line)] flex items-center justify-between">
                      <span className="text-[12px] font-semibold text-[var(--ink)]">
                        Bảng giá cơ sở (GCS) đối nghịch đầu mối
                      </span>
                      <label className="flex items-center gap-1.5 text-[11px] text-[var(--ink-2)] font-medium cursor-pointer">
                        <input
                          type="checkbox"
                          checked={syncDo10ppm}
                          onChange={(e) => setSyncDo10ppm(e.target.checked)}
                        />
                        <span>Đồng bộ DO 0,05S sang DO 0,001S</span>
                      </label>
                    </div>

                    <div className="p-3 space-y-3">
                      {[
                        { code: 'RON95-E10',   label: 'Xăng E10 RON 95-III' },
                        { code: 'RON95-E10-V', label: 'Xăng E10 RON 95-V' },
                        { code: 'DO-005S',     label: 'Dầu Điêzen 0,05S-II' },
                        { code: 'DO-0001S',    label: 'Dầu Điêzen 0,001S-V' },
                      ].map((item) => {
                        const rowData = gcsFormState.gcs_rows?.[item.code] || { gcs_06: 0, gnk_today: 0, forecast_profit_loss: 0 };
                        const fpl = Number(rowData.forecast_profit_loss || 0);

                        return (
                          <div key={item.code} className="grid grid-cols-12 gap-2 items-center pb-2 border-b border-[var(--line)] last:border-b-0 last:pb-0">
                            <div className="col-span-4">
                              <div className="font-semibold text-[var(--ink)] text-[12px]">{item.label}</div>
                              <div className="text-[11px] text-[var(--mute)] erp-mono">{item.code}</div>
                            </div>
                            <div className="col-span-2">
                              <div className="text-[11px] text-[var(--mute)] mb-0.5">GCS-06</div>
                              <input
                                type="number"
                                value={rowData.gcs_06 || 0}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  setGcsFormState((prev) => {
                                    const nextRows = { ...prev.gcs_rows };
                                    nextRows[item.code] = { ...(nextRows[item.code] || {}), gcs_06: val };
                                    if (item.code === 'DO-005S' && syncDo10ppm) {
                                      nextRows['DO-0001S'] = { ...(nextRows['DO-0001S'] || {}), gcs_06: val };
                                    }
                                    return { ...prev, gcs_rows: nextRows };
                                  });
                                }}
                                className="erp-input erp-mono w-full font-semibold"
                              />
                            </div>
                            <div className="col-span-2">
                              <div className="text-[11px] text-[var(--mute)] mb-0.5">GNK ngày</div>
                              <input
                                type="number"
                                value={rowData.gnk_today || 0}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  setGcsFormState((prev) => {
                                    const nextRows = { ...prev.gcs_rows };
                                    nextRows[item.code] = { ...(nextRows[item.code] || {}), gnk_today: val };
                                    if (item.code === 'DO-005S' && syncDo10ppm) {
                                      nextRows['DO-0001S'] = { ...(nextRows['DO-0001S'] || {}), gnk_today: val };
                                    }
                                    return { ...prev, gcs_rows: nextRows };
                                  });
                                }}
                                className="erp-input erp-mono w-full font-semibold"
                              />
                            </div>
                            <div className="col-span-4">
                              <div className="text-[11px] text-[var(--mute)] mb-0.5">DB GCS Lời(+)/Lỗ(-)</div>
                              <input
                                type="number"
                                step="10"
                                value={rowData.forecast_profit_loss ?? 0}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  setGcsFormState((prev) => {
                                    const nextRows = { ...prev.gcs_rows };
                                    nextRows[item.code] = { ...(nextRows[item.code] || {}), forecast_profit_loss: val };
                                    if (item.code === 'DO-005S' && syncDo10ppm) {
                                      nextRows['DO-0001S'] = { ...(nextRows['DO-0001S'] || {}), forecast_profit_loss: val };
                                    }
                                    return { ...prev, gcs_rows: nextRows };
                                  });
                                }}
                                className={`erp-input erp-mono w-full font-semibold ${
                                  fpl > 0
                                    ? 'border-[var(--ok)] text-[var(--ok)]'
                                    : fpl < 0
                                    ? 'border-[var(--flame)] text-[var(--flame)]'
                                    : ''
                                }`}
                              />
                              <div className="text-[11px] mt-0.5 font-medium">
                                {fpl > 0 ? (
                                  <span className="text-[var(--flame)]">→ Dự báo GBL giảm -{fpl} đ/L</span>
                                ) : fpl < 0 ? (
                                  <span className="text-[var(--ok)]">→ Dự báo GBL tăng +{Math.abs(fpl)} đ/L</span>
                                ) : (
                                  <span className="text-[var(--mute)]">→ Dự báo GBL đi ngang</span>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-[var(--line)] bg-[var(--surface-muted)] flex flex-wrap items-center justify-between gap-3">
              <div className="text-[12px] text-[var(--mute)] flex items-center gap-1.5 font-medium">
                <i className="ph ph-shield-check text-[14px] text-[var(--teal)]" aria-hidden="true" />
                <span>Tự động đồng bộ sang Ticker và Bảng khuyến nghị nhập hàng theo bồn</span>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="secondary" size="lg" onClick={() => setIsGcsModalOpen(false)}>
                  Đóng
                </Button>
                <button
                  type="button"
                  onClick={handleApplyGcsBulletin}
                  disabled={isParsingGcsImage}
                  className={`h-[40px] px-4 rounded-[var(--radius-md)] text-white text-[13px] font-semibold flex items-center gap-1.5 ${
                    isParsingGcsImage
                      ? 'bg-[var(--mute)] cursor-not-allowed opacity-70'
                      : 'bg-[var(--teal)] hover:bg-[var(--teal-hover)] cursor-pointer'
                  }`}
                >
                  <i className={`ph ${isParsingGcsImage ? 'ph-spinner animate-spin' : 'ph-check'} text-[16px]`} aria-hidden="true" />
                  <span>{isParsingGcsImage ? 'Đang quét AI...' : 'Áp dụng vào Bảng tin'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Toast thông báo GCS phẳng */}
      {gcsToast && (
        <div className="fixed bottom-6 right-6 z-50 bg-[var(--ink)] text-white px-4 py-2.5 rounded-[var(--radius-md)] border border-[var(--line-strong)] flex items-center gap-2 text-[13px] font-medium">
          <i className="ph ph-check-circle text-[var(--ok)] text-[16px]" aria-hidden="true" />
          <span>{gcsToast}</span>
        </div>
      )}
    </div>
  );
}
