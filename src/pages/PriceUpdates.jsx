import React, { useState, useRef, useMemo, useEffect, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { toPng } from 'html-to-image';
import VoucherPreviewModal from '../components/VoucherPreviewModal';
import BrandLogo from '../components/BrandLogo';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { isSupabaseMode } from '../utils/dataMode';
import { compressImageToBase64, extractEdgeInvokeErrorDetail } from '../utils/gcsImageParser';
import { getTodayVN } from '../utils/vnDate';
import { validatePriceAdjustmentItems } from '../utils/appSafetyGuards';
import {
  getPriceNoticeSignedUrl,
  parseEffectiveAtMs,
  resolveEffectiveAndPendingAdjustments,
} from '../services/priceAdjustmentService';
import {
  getDirectorSealSignedUrl,
  uploadDirectorSealAsset,
} from '../services/fuelProcurementService';
import { Badge, Button, DataTableShell } from '../components/ui/IndustrialUI';

const MAX_PRICE_PDF_BYTES = 8 * 1024 * 1024;

const computeZone2FromZone1 = (z1) => {
  const n = Number(z1 || 0);
  return n > 0 ? Math.round((n * 1.02) / 10) * 10 : 0;
};

const readFileAsDataUrl = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Không thể đọc dữ liệu tệp từ thiết bị.'));
    reader.readAsDataURL(file);
  });

const isRetiredE5Fuel = (itemOrCode, rawName = '') => {
  const txt =
    typeof itemOrCode === 'string'
      ? `${itemOrCode} ${rawName}`.toUpperCase()
      : `${itemOrCode?.item_code || itemOrCode?.code || ''} ${itemOrCode?.item_name || itemOrCode?.name || ''}`.toUpperCase();
  return /\bE5\b|E5[_-]?RON|RON\s*92|RON92|XANG-E5/.test(txt);
};

const isFuelCatalogItem = (item) => {
  if (!item || item.is_active === false) return false;
  if (isRetiredE5Fuel(item)) return false;
  const code = String(item.item_code || item.code || '').trim().toUpperCase();
  const type = String(item.item_type || '').trim().toUpperCase();
  if (!code || code.startsWith('DV-') || code.startsWith('CCDC-') || type === 'DICH_VU' || type === 'CCDC') {
    return false;
  }
  if (/^(RON|E10|DO[_-]|DIEZEL|DIESEL|XANG|DAU)/i.test(code)) return true;
  const group = String(item.item_group || '').toUpperCase();
  if (group.includes('XĂNG DẦU') || group.includes('XANG DAU') || group.includes('FUEL')) return true;
  return Number(item.env_tax_per_unit || 0) > 0;
};

const mapFuelCodeFromText = (rawCode, rawName, catalogOptions = []) => {
  const codeTrim = String(rawCode || '').trim().toUpperCase();
  if (codeTrim && Array.isArray(catalogOptions)) {
    const exact = catalogOptions.find((c) => String(c.item_code || '').trim().toUpperCase() === codeTrim);
    if (exact?.item_code) return exact.item_code;
  }

  const txt = `${codeTrim} ${String(rawName || '')}`.toUpperCase();
  const isDiesel = /\bDO\b|DO[_-]|DIEZEN|ĐIÊZEN|DIESEL|0[.,]001|0[.,]05|10PPM|500PPM/.test(txt);
  const isLevel5 = /MỨC\s*5|MUC\s*5|\bM5\b|[\s-]V\b|95-V|E10-V|001S-V/.test(txt);

  if (isDiesel) {
    if (/0[.,]001|DO.?0001|10PPM/.test(txt) || isLevel5) return 'DO-0001S-M5';
    return 'DO-005S-M2';
  }
  if (/\bE5\b|RON\s*92|RON92/.test(txt)) return 'RON92-E5-M2';
  if (/\bE10\b|E10[\s_-]?RON|RON95[\s_-]?E10/.test(txt)) {
    return isLevel5 ? 'RON95-E10-V' : 'RON95-E10-M3';
  }
  if (/RON\s*95|RON95/.test(txt)) {
    return isLevel5 ? 'RON95-M5' : 'RON95_III';
  }
  return codeTrim || null;
};

const DEFAULT_FUEL_ITEMS = [
  {
    item_code: 'RON95-E10-M3',
    item_name: 'Xăng E10 RON 95-III',
    zone1_old: '',
    zone1_new: '',
    zone1_diff: 0,
    zone2_old: '',
    zone2_new: '',
    zone2_diff: 0,
  },
  {
    item_code: 'RON95-E10-V',
    item_name: 'Xăng E10 RON 95-V',
    zone1_old: '',
    zone1_new: '',
    zone1_diff: 0,
    zone2_old: '',
    zone2_new: '',
    zone2_diff: 0,
  },
  {
    item_code: 'DO-005S-M2',
    item_name: 'Dầu Điêzen 0,05S-II',
    zone1_old: '',
    zone1_new: '',
    zone1_diff: 0,
    zone2_old: '',
    zone2_new: '',
    zone2_diff: 0,
  },
  {
    item_code: 'DO-0001S-M5',
    item_name: 'Dầu Điêzen 0,001S-V',
    zone1_old: '',
    zone1_new: '',
    zone1_diff: 0,
    zone2_old: '',
    zone2_new: '',
    zone2_diff: 0,
  },
];

function parsePastedPriceText(text, catalogOptions = []) {
  if (!text || typeof text !== 'string') return null;
  const result = {
    bct_dispatch_no: '',
    bct_dispatch_date: '',
    effective_time: '15:00',
    effective_date: '',
    prices: {},
    items: [],
  };

  const dispatchMatch = text.match(/(\d{3,5}\/BCT(?:-[A-Z]+)?)/i);
  if (dispatchMatch) {
    result.bct_dispatch_no = dispatchMatch[1].toUpperCase();
  }

  const dateMatches = text.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/g);
  if (dateMatches && dateMatches.length > 0) {
    const parts = dateMatches[0].split(/[\/\-]/);
    result.effective_date = `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
    result.bct_dispatch_date = result.effective_date;
  }

  const timeMatch = text.match(/(\d{1,2})[h:](\d{2})/i);
  if (timeMatch) {
    result.effective_time = `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}`;
  }

  const seenCodes = new Set();
  const lines = text.split('\n');
  lines.forEach((line) => {
    const numMatches = line.match(/\b(\d{1,2}[\.,]\d{3}|\d{5})\b/g);
    if (!numMatches) return;
    const cleanNumbers = numMatches
      .map((n) => Number(n.replace(/[\.,]/g, '')))
      .filter((n) => n >= 10000 && n <= 80000);
    if (cleanNumbers.length === 0) return;

    const mappedCode = mapFuelCodeFromText('', line, catalogOptions);
    if (!mappedCode || seenCodes.has(mappedCode)) return;
    seenCodes.add(mappedCode);

    const z1 = cleanNumbers[0];
    const z2 = cleanNumbers.length >= 2 && cleanNumbers[1] >= z1 ? cleanNumbers[1] : null;
    result.prices[mappedCode] = z1;
    result.items.push({
      item_code: mappedCode,
      item_name: line.replace(/[\d.,]+/g, ' ').replace(/\s+/g, ' ').trim(),
      region1: z1,
      region2: z2,
    });
  });

  return result;
}

export default function PriceUpdates() {
  const { userProfile } = useAuth();
  const {
    stations = [],
    systemConfig,
    updateSystemConfig,
    itemsCatalog = [],
    priceAdjustments = [],
    priceAdjustmentsLoading = false,
    pendingPriceAdjustment = null,
    refreshPriceAdjustments,
    publishPriceAdjustment,
    acknowledgePriceChange,
    voidPriceAdjustment,
    compressFieldImage,
    currentRetailPrices = {},
  } = useData();

  // Danh mục mặt hàng xăng dầu thật từ Danh mục VTHH (public.fuel_categories)
  const fuelCatalogOptions = useMemo(() => {
    const rawList =
      Array.isArray(itemsCatalog) && itemsCatalog.length > 0
        ? itemsCatalog
        : Array.isArray(systemConfig?.fuelCategories)
          ? systemConfig.fuelCategories
          : [];
    const filtered = rawList
      .filter(isFuelCatalogItem)
      .map((it) => ({
        id: it.id || null,
        item_code: String(it.item_code || it.code || '').trim().toUpperCase(),
        item_name: String(it.item_name || it.name || it.item_code || '').trim(),
        retail_price_zone1: Number(it.retail_price_zone1 ?? it.zone1_price ?? it.unit_price ?? 0),
        retail_price_zone2: Number(it.retail_price_zone2 ?? it.zone2_price ?? 0),
      }));

    const byCode = new Map();
    filtered.forEach((it) => {
      if (it.item_code && !byCode.has(it.item_code)) byCode.set(it.item_code, it);
    });

    if (byCode.size === 0) {
      return DEFAULT_FUEL_ITEMS.map((d) => ({
        id: null,
        item_code: d.item_code,
        item_name: d.item_name,
        retail_price_zone1: 0,
        retail_price_zone2: 0,
      }));
    }

    return Array.from(byCode.values()).sort((a, b) => a.item_code.localeCompare(b.item_code));
  }, [itemsCatalog, systemConfig?.fuelCategories]);

  const [activeTab, setActiveTab] = useState('PREVIEW'); // 'PREVIEW' | 'CREATE' | 'HISTORY'
  const [previewSubTab, setPreviewSubTab] = useState('ZALO_PNG'); // 'ZALO_PNG' | 'A4_DECISION'
  const hasZone2Stations = useMemo(
    () => (stations || []).some((st) => Number(st?.region_zone) === 2 || st?.price_zone === 'ZONE_2'),
    [stations]
  );
  const [pngZoneMode, setPngZoneMode] = useState('ZONE1'); // 'ZONE1' | 'ZONE2' | 'BOTH'
  const [directorSealUrl, setDirectorSealUrl] = useState('');
  const [showSealOnDecision, setShowSealOnDecision] = useState(true);
  const [uploadingDecisionSeal, setUploadingDecisionSeal] = useState(false);
  const decisionSheetRef = useRef(null);
  const [selectedAdjustmentId, setSelectedAdjustmentId] = useState(null);
  const [toastMsg, setToastMsg] = useState('');
  const [errorBanner, setErrorBanner] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadingAction, setLoadingAction] = useState(''); // '' | 'FILE' | 'ONLINE' | 'ZALO'
  const [isAutoFilled, setIsAutoFilled] = useState(false);
  const [autoFillStatus, setAutoFillStatus] = useState('IDLE'); // 'IDLE' | 'INFO' | 'SUCCESS' | 'ERROR'
  const [autoFillNotice, setAutoFillNotice] = useState('');
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [pasteRawText, setPasteRawText] = useState('');
  const [previewVoucherNo, setPreviewVoucherNo] = useState(null);

  // Tệp công văn gốc (File object trong RAM để upload lên bucket price-notices khi Ban hành)
  const [pendingNoticeFile, setPendingNoticeFile] = useState(null);
  const [openingFileKey, setOpeningFileKey] = useState('');

  // Modal thu hồi (VOIDED) kỳ điều hành giá (DIRECTOR / ACCOUNTANT)
  const [voidModalAdj, setVoidModalAdj] = useState(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidError, setVoidError] = useState('');
  const [isVoiding, setIsVoiding] = useState(false);

  // Modal chụp ảnh cột bơm xác nhận đổi giá
  const [ackModalStation, setAckModalStation] = useState(null);
  const [ackPumpPhoto, setAckPumpPhoto] = useState(null);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);

  const fileInputRef = useRef(null);
  const noticeAttachInputRef = useRef(null);
  const photoInputRef = useRef(null);
  const zaloCardRef = useRef(null);
  const lastFocusRefreshRef = useRef(0);

  const canPublish = ['DIRECTOR', 'ACCOUNTANT'].includes(userProfile?.role_code);

  const formatDateDDMMYYYY = (isoDate) => {
    if (!isoDate || typeof isoDate !== 'string') return '';
    const parts = isoDate.slice(0, 10).split('-');
    return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : isoDate;
  };

  const formatFileSize = (bytes) => {
    const n = Number(bytes || 0);
    if (n <= 0) return '';
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  };

  // Đồng bộ dự phòng khi người dùng quay lại tab / ứng dụng di động (debounce 2.5s)
  const handleManualRefresh = useCallback(
    async ({ silent = false } = {}) => {
      if (typeof refreshPriceAdjustments !== 'function') return;
      if (!silent) setIsRefreshing(true);
      try {
        await refreshPriceAdjustments();
        if (!silent) {
          setErrorBanner('');
          setToastMsg('Đã làm mới danh sách kỳ điều hành giá từ hệ thống.');
          setTimeout(() => setToastMsg(''), 3500);
        }
      } finally {
        if (!silent) setIsRefreshing(false);
      }
    },
    [refreshPriceAdjustments]
  );

  useEffect(() => {
    if (!isSupabaseMode() || typeof refreshPriceAdjustments !== 'function') return undefined;
    const triggerDebouncedRefresh = () => {
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < 2500) return;
      lastFocusRefreshRef.current = now;
      refreshPriceAdjustments();
    };
    const onFocus = () => triggerDebouncedRefresh();
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        triggerDebouncedRefresh();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [refreshPriceAdjustments]);

  const effectiveAdjustment = useMemo(
    () => resolveEffectiveAndPendingAdjustments(priceAdjustments, Date.now()).effective,
    [priceAdjustments, currentRetailPrices]
  );

  const getAdjustmentStatusMeta = (adj) => {
    if (!adj || adj.id === 'draft-preview' || adj.status === 'DRAFT') {
      return { tone: 'neutral', label: 'Bản nháp đối chiếu', isPending: false, isVoided: false, isEffective: false };
    }
    if (adj.status === 'VOIDED') {
      return { tone: 'flame', label: 'Đã thu hồi (VOIDED)', isPending: false, isVoided: true, isEffective: false };
    }
    const effMs = parseEffectiveAtMs(adj);
    const nowMs = Date.now();
    const dateLabel = formatDateDDMMYYYY(adj.effective_date) || '—';
    const timeLabel = adj.effective_time || '15:00';
    if (adj.status === 'PUBLISHED' && effMs > nowMs) {
      return {
        tone: 'fuel',
        label: `Chờ hiệu lực (từ ${timeLabel} ${dateLabel})`,
        isPending: true,
        isVoided: false,
        isEffective: false,
      };
    }
    if (effectiveAdjustment && (adj.id === effectiveAdjustment.id || adj.decision_no === effectiveAdjustment.decision_no)) {
      return { tone: 'ok', label: 'Đang áp dụng', isPending: false, isVoided: false, isEffective: true };
    }
    if (adj.id === 'default-active') {
      return { tone: 'ok', label: 'Đang áp dụng', isPending: false, isVoided: false, isEffective: true };
    }
    return { tone: 'neutral', label: 'Đã ban hành (Kỳ trước)', isPending: false, isVoided: false, isEffective: false };
  };

  const formatVND = (num) =>
    new Intl.NumberFormat('vi-VN').format(Math.round(Number(num || 0)));

  const formatDiff = (num) => {
    const val = Number(num || 0);
    if (val > 0) return `+${formatVND(val)}`;
    if (val < 0) return `-${formatVND(Math.abs(val))}`;
    return '0';
  };

  const resolveOldPriceForCode = useCallback(
    (itemCode) => {
      const targetCode = String(itemCode || '').trim().toUpperCase();
      const publishedList = (Array.isArray(priceAdjustments) ? priceAdjustments : []).filter(
        (p) => p && Array.isArray(p.items) && p.items.length > 0
      );
      const latestPublished = publishedList.find((p) => p.status === 'PUBLISHED') || publishedList[0];
      const fromHistory = latestPublished?.items?.find(
        (it) => String(it.item_code || '').trim().toUpperCase() === targetCode
      );
      if (fromHistory && Number(fromHistory.zone1_new || 0) > 0) {
        const z1Old = Number(fromHistory.zone1_new);
        const z2Old = Number(fromHistory.zone2_new || 0) || computeZone2FromZone1(z1Old);
        return { z1Old, z2Old };
      }

      const fromCatalog = fuelCatalogOptions.find((c) => c.item_code === targetCode);
      if (fromCatalog && Number(fromCatalog.retail_price_zone1 || 0) > 0) {
        const z1Old = Number(fromCatalog.retail_price_zone1);
        const z2Old = Number(fromCatalog.retail_price_zone2 || 0) || computeZone2FromZone1(z1Old);
        return { z1Old, z2Old };
      }

      const rp = currentRetailPrices || {};
      let z1Fallback = Number(rp[targetCode] || rp[`${targetCode}_ZONE1`] || 0);
      if (!z1Fallback) {
        if (targetCode.includes('0001S')) z1Fallback = Number(rp.DO_0001S || rp.DO0001S || 0);
        else if (targetCode.includes('005S')) z1Fallback = Number(rp.DO_005S || rp.DO005S || 0);
        else if (targetCode.includes('RON95-E10-V') || targetCode.includes('RON95-M5') || targetCode === 'RON95_V') {
          z1Fallback = Number(rp.RON95_V || rp['RON95-E10-V'] || rp['RON95-M5'] || 0);
        }
        else if (targetCode.includes('RON95') || targetCode.includes('E10')) z1Fallback = Number(rp.RON95_III || rp.RON95 || 0);
      }
      return {
        z1Old: z1Fallback > 0 ? z1Fallback : 0,
        z2Old: z1Fallback > 0 ? computeZone2FromZone1(z1Fallback) : 0,
      };
    },
    [priceAdjustments, fuelCatalogOptions, currentRetailPrices]
  );

  // Form tạo / chỉnh sửa kỳ điều chỉnh giá mới
  const [formData, setFormData] = useState(() => {
    const list = Array.isArray(priceAdjustments) ? priceAdjustments : [];
    const latest = list.find((p) => p.status === 'PUBLISHED') || list[0];
    const latestNonE5 = (latest?.items || []).filter((it) => !isRetiredE5Fuel(it));
    const latestItems = latestNonE5.length > 0 ? latestNonE5 : DEFAULT_FUEL_ITEMS;
    return {
      decision_no: '',
      bct_dispatch_no: latest?.bct_dispatch_no || '9846/BCT-TTTN',
      bct_dispatch_date: getTodayVN(),
      effective_time: '15:00',
      effective_date: getTodayVN(),
      recipient_text: 'Quý Khách Hàng; Quý Đối Tác & Các Cửa Hàng Trực Thuộc',
      source_method: 'MANUAL',
      items: latestItems.map((it) => {
        const z1 = Number(it.zone1_new || it.zone1_old || 0) || resolveOldPriceForCode(it.item_code).z1Old;
        const z2 = Number(it.zone2_new || it.zone2_old || 0) || computeZone2FromZone1(z1);
        return {
          ...it,
          zone1_old: z1 || '',
          zone1_new: z1 || '',
          zone1_diff: 0,
          zone2_old: z2 || '',
          zone2_new: z2 || '',
          zone2_diff: 0,
        };
      }),
    };
  });

  // Kỳ điều chỉnh đang kích hoạt hiển thị (ưu tiên DRAFT_PREVIEW sau khi AI OCR / Kéo giá trực tuyến)
  const activeAdjustment = useMemo(() => {
    const list = Array.isArray(priceAdjustments) ? priceAdjustments : [];
    const defaultStationAcks = stations.map((st) => ({
      station_id: st.id,
      station_code: st.station_code || st.code,
      station_name: st.station_name || st.name,
      price_zone: st.price_zone || 'ZONE_1',
      acknowledged: false,
      acknowledged_by: null,
      acknowledged_at: null,
    }));

    if (selectedAdjustmentId === 'DRAFT_PREVIEW') {
      return {
        id: 'draft-preview',
        decision_no: formData.decision_no || 'BẢN NHÁP ĐỐI CHIẾU',
        bct_dispatch_no: formData.bct_dispatch_no || 'Chưa có số CV',
        bct_dispatch_date: formData.bct_dispatch_date || getTodayVN(),
        effective_time: formData.effective_time || '15:00',
        effective_date: formData.effective_date || getTodayVN(),
        recipient_text: formData.recipient_text || 'Quý Khách Hàng; Quý Đối Tác & Các Cửa Hàng Trực Thuộc',
        source_method: formData.source_method || 'AI_PROXY',
        status: 'DRAFT',
        items: formData.items,
        station_acknowledgements: defaultStationAcks,
        published_by: systemConfig?.companyLegal?.signatories?.director
          ? `${systemConfig.companyLegal.signatories.director} (Giám Đốc)`
          : 'Ban Giám Đốc',
      };
    }

    if (selectedAdjustmentId) {
      return list.find((p) => p.id === selectedAdjustmentId || p.decision_no === selectedAdjustmentId) || effectiveAdjustment || list[0];
    }
    const published = list.filter((p) => p.status === 'PUBLISHED');
    return effectiveAdjustment || pendingPriceAdjustment || published[0] || list[0] || {
      id: 'default-active',
      decision_no: 'QĐDG-HIỆN-HÀNH',
      bct_dispatch_no: 'Chưa ban hành kỳ mới',
      bct_dispatch_date: getTodayVN(),
      effective_time: '15:00',
      effective_date: getTodayVN(),
      recipient_text: 'Quý Khách Hàng; Quý Đối Tác & Các Cửa Hàng Trực Thuộc',
      status: 'PUBLISHED',
      items: DEFAULT_FUEL_ITEMS.map((it) => {
        const { z1Old, z2Old } = resolveOldPriceForCode(it.item_code);
        return {
          ...it,
          zone1_old: z1Old,
          zone1_new: z1Old,
          zone1_diff: 0,
          zone2_old: z2Old,
          zone2_new: z2Old,
          zone2_diff: 0,
        };
      }),
      station_acknowledgements: defaultStationAcks,
      published_by: systemConfig?.companyLegal?.signatories?.director
        ? `${systemConfig.companyLegal.signatories.director} (Giám Đốc)`
        : 'Ban Giám Đốc',
      published_at: new Date().toISOString(),
    };
  }, [priceAdjustments, selectedAdjustmentId, stations, formData, systemConfig, currentRetailPrices]);

  const showToast = (msg) => {
    setErrorBanner('');
    setToastMsg(String(msg || '').replace(/!+$/g, ''));
    setTimeout(() => setToastMsg(''), 4500);
  };

  const showError = (msg) => {
    setErrorBanner(String(msg || '').replace(/!+$/g, ''));
  };

  // Đổi mã mặt hàng trên 1 dòng theo Danh mục VTHH hiện có
  const handleSelectRowFuelCode = (index, nextCode) => {
    const cleanCode = String(nextCode || '').trim().toUpperCase();
    if (!cleanCode) return;
    const catalogMatch = fuelCatalogOptions.find((c) => c.item_code === cleanCode);
    const { z1Old, z2Old } = resolveOldPriceForCode(cleanCode);

    setFormData((prev) => {
      const nextItems = [...prev.items];
      const curr = nextItems[index];
      if (!curr) return prev;
      const nextName = catalogMatch?.item_name || cleanCode;
      const z1New = Number(curr.zone1_new || 0) || z1Old;
      const z2New = Number(curr.zone2_new || 0) || z2Old || computeZone2FromZone1(z1New);
      nextItems[index] = {
        ...curr,
        fuel_category_id: catalogMatch?.id || null,
        item_code: cleanCode,
        item_name: nextName,
        zone1_old: z1Old || '',
        zone1_new: z1New || '',
        zone1_diff: z1Old > 0 && z1New > 0 ? z1New - z1Old : 0,
        zone2_old: z2Old || '',
        zone2_new: z2New || '',
        zone2_diff: z2Old > 0 && z2New > 0 ? z2New - z2Old : 0,
      };
      return { ...prev, items: nextItems };
    });
  };

  // Thêm 1 mặt hàng mới từ Danh mục VTHH vào bảng giá
  const handleAddFuelRow = () => {
    const usedCodes = new Set((formData.items || []).map((it) => String(it.item_code || '').toUpperCase()));
    const nextOpt = fuelCatalogOptions.find((c) => !usedCodes.has(c.item_code));
    if (!nextOpt) {
      showError('Tất cả mặt hàng xăng dầu trong Danh mục VTHH đã có trong bảng giá.');
      return;
    }
    const { z1Old, z2Old } = resolveOldPriceForCode(nextOpt.item_code);
    setFormData((prev) => ({
      ...prev,
      items: [
        ...(prev.items || []),
        {
          fuel_category_id: nextOpt.id || null,
          item_code: nextOpt.item_code,
          item_name: nextOpt.item_name,
          zone1_old: z1Old || '',
          zone1_new: z1Old || '',
          zone1_diff: 0,
          zone2_old: z2Old || '',
          zone2_new: z2Old || '',
          zone2_diff: 0,
        },
      ],
    }));
  };

  // Gỡ 1 mặt hàng khỏi bảng giá (VD: không bán Xăng E5)
  const handleRemoveFuelRow = (index) => {
    setFormData((prev) => {
      if (!Array.isArray(prev.items) || prev.items.length <= 1) return prev;
      return {
        ...prev,
        items: prev.items.filter((_, idx) => idx !== index),
      };
    });
  };

  // Cập nhật giá mới và tính diff tự động
  const handleItemPriceChange = (index, field, value) => {
    const num = Number(value.replace(/[^0-9]/g, '') || 0);
    setFormData((prev) => {
      const nextItems = [...prev.items];
      const item = { ...nextItems[index] };
      if (field === 'zone1_new') {
        item.zone1_new = num;
        item.zone1_diff = num - Number(item.zone1_old || 0);
        // Gợi ý giá Vùng 2 tự động (+2%) nếu người dùng chưa nhập
        if (!item.zone2_new_custom) {
          const z2 = Math.round((num * 1.02) / 10) * 10;
          item.zone2_new = z2;
          item.zone2_diff = z2 - Number(item.zone2_old || 0);
        }
      } else if (field === 'zone2_new') {
        item.zone2_new = num;
        item.zone2_new_custom = true;
        item.zone2_diff = num - Number(item.zone2_old || 0);
      } else if (field === 'zone1_old') {
        item.zone1_old = num;
        item.zone1_diff = Number(item.zone1_new || 0) - num;
      } else if (field === 'zone2_old') {
        item.zone2_old = num;
        item.zone2_diff = Number(item.zone2_new || 0) - num;
      }
      nextItems[index] = item;
      return { ...prev, items: nextItems };
    });
  };

  const invokeAiMarketProxy = async (bodyPayload) => {
    if (!isSupabaseMode() || !isSupabaseConfigured || !supabase?.functions?.invoke) {
      return {
        ok: false,
        error: 'Chế độ Local không kết nối Supabase AI — vui lòng dùng Dán tin Zalo hoặc nhập số liệu thủ công.',
        upstreamStatus: null,
        attemptDetails: [],
      };
    }

    let invokeHeaders;
    if (typeof supabase.auth?.getSession === 'function') {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const accessToken = sessionData?.session?.access_token;
        if (!accessToken) {
          return {
            ok: false,
            error: '[HTTP 401] Phiên đăng nhập đã hết hạn hoặc thiếu JWT hợp lệ. Vui lòng đăng nhập lại.',
            upstreamStatus: 401,
            attemptDetails: [],
          };
        }
        invokeHeaders = { Authorization: `Bearer ${accessToken}` };
      } catch {
        // Fallback để SDK tự gắn Authorization header
      }
    }

    const startedAt = Date.now();
    const { data, error } = await supabase.functions.invoke('ai-market-proxy', {
      body: bodyPayload,
      ...(invokeHeaders ? { headers: invokeHeaders } : {}),
    });
    const clientDurationMs = Date.now() - startedAt;

    if (error || !data || data.ok === false) {
      const detail = await extractEdgeInvokeErrorDetail(error, data);
      const statusTag = detail.upstreamStatus ? `[HTTP ${detail.upstreamStatus}] ` : '';
      const attemptDetails = Array.isArray(detail.attemptDetails) ? detail.attemptDetails : [];
      const attemptedModels = Array.isArray(detail.attemptedModels) ? detail.attemptedModels : [];
      let errMsg = `${statusTag}${detail.message}`;
      if (attemptDetails.length > 0 && !errMsg.includes(attemptDetails[0].model)) {
        errMsg = `${errMsg} (${attemptDetails.map((d) => `${d.model}: ${d.outcome}`).join(' | ')})`;
      } else if (attemptedModels.length > 0 && !errMsg.includes(attemptedModels[0])) {
        errMsg = `${errMsg} (Đã thử: ${attemptedModels.join(' -> ')})`;
      }
      return {
        ok: false,
        error: errMsg,
        upstreamStatus: detail.upstreamStatus,
        attemptDetails,
        attemptedModels,
        durationMs: typeof detail.durationMs === 'number' ? detail.durationMs : clientDurationMs,
      };
    }

    return {
      ok: true,
      data: data.data,
      source: data.source || 'AI_MARKET_PROXY',
      model: data.model || '',
      fallbackUsed: Boolean(data.fallbackUsed),
      attemptDetails: Array.isArray(data.attemptDetails) ? data.attemptDetails : [],
      attemptedModels: Array.isArray(data.attemptedModels) ? data.attemptedModels : [],
      durationMs: typeof data.durationMs === 'number' ? data.durationMs : clientDurationMs,
    };
  };

  // NẠP TỰ ĐỘNG 1: Xử lý tệp ảnh/PDF (dùng chung cho nút Tải ảnh/PDF và Dán ảnh Ctrl+V)
  const processNoticeFile = async (file) => {
    if (!file || isSubmitting) return;

    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
    const isImage = file.type.startsWith('image/');

    if (!isPdf && !isImage) {
      showError('Định dạng tệp chưa hỗ trợ. Vui lòng chọn ảnh (JPG, PNG, WEBP) hoặc file PDF công văn.');
      return;
    }

    if (isPdf && file.size > MAX_PRICE_PDF_BYTES) {
      showError(
        `Tệp PDF quá lớn (${(file.size / (1024 * 1024)).toFixed(1)} MB). Vui lòng chọn PDF tối đa 8 MB hoặc chụp ảnh bảng giá.`
      );
      return;
    }

    setPendingNoticeFile(file);
    setIsSubmitting(true);
    setLoadingAction('FILE');
    setErrorBanner('');
    setAutoFillStatus('INFO');
    setAutoFillNotice(
      isPdf ? 'Đang tải và bóc tách công văn PDF bằng AI...' : 'Đang nén ảnh và bóc tách bảng giá bằng AI...'
    );

    try {
      const dataUrl = isPdf ? await readFileAsDataUrl(file) : await compressImageToBase64(file);
      const mimeType = isPdf ? 'application/pdf' : 'image/jpeg';

      const res = await invokeAiMarketProxy({
        action: 'PARSE_PRICE_NOTICE',
        fileBase64: dataUrl,
        mimeType,
        catalogItems: fuelCatalogOptions.map((c) => ({
          item_code: c.item_code,
          item_name: c.item_name,
        })),
      });

      if (!res.ok || !res.data) {
        setAutoFillStatus('ERROR');
        setAutoFillNotice(res.error || 'Không thể bóc tách công văn giá từ tệp đính kèm.');
        showError(res.error || 'Không thể bóc tách công văn giá từ tệp đính kèm.');
        return;
      }

      applyParsedDataToForm(res.data, isPdf ? 'OCR_PDF' : 'OCR_IMAGE');
      setIsAutoFilled(true);
      setSelectedAdjustmentId('DRAFT_PREVIEW');
      setActiveTab('CREATE');

      const secLabel = `${(res.durationMs / 1000).toFixed(1).replace('.', ',')}s`;
      const modelLabel = res.model
        ? `${res.model} • ${secLabel}${res.fallbackUsed ? ' • tự động chuyển dự phòng' : ''}`
        : secLabel;
      setAutoFillStatus('SUCCESS');
      setAutoFillNotice(`Đã bóc tách công văn bằng AI (${modelLabel}) — Vui lòng kiểm tra trước khi Ban hành.`);
      showToast(`Đã bóc tách công văn thành công (${modelLabel}).`);
    } catch (err) {
      const msg = String(err?.message || 'Lỗi đọc tệp đầu vào').replace(/!+$/g, '');
      setAutoFillStatus('ERROR');
      setAutoFillNotice(`Lỗi xử lý tệp: ${msg}`);
      showError(`Không thể đọc tệp: ${msg}`);
    } finally {
      setIsSubmitting(false);
      setLoadingAction('');
    }
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (e.target) e.target.value = '';
    if (!file) return;
    await processNoticeFile(file);
  };

  // Hỗ trợ dán ảnh công văn / bảng giá trực tiếp bằng Ctrl+V trên trang Điều hành giá
  const processNoticeFileRef = useRef(processNoticeFile);
  processNoticeFileRef.current = processNoticeFile;

  useEffect(() => {
    if (!canPublish) return undefined;
    const onPasteImage = (event) => {
      if (showPasteModal || voidModalAdj || ackModalStation) return;
      const items = event.clipboardData?.items;
      if (!items || items.length === 0) return;
      for (let i = 0; i < items.length; i += 1) {
        const it = items[i];
        if (it.kind === 'file' && String(it.type || '').startsWith('image/')) {
          const blob = it.getAsFile();
          if (blob) {
            event.preventDefault();
            const ext = blob.type === 'image/png' ? 'png' : 'jpg';
            const pastedFile =
              typeof File !== 'undefined'
                ? new File([blob], `bang_gia_dan_${Date.now()}.${ext}`, { type: blob.type || 'image/png' })
                : blob;
            processNoticeFileRef.current(pastedFile);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPasteImage);
    return () => window.removeEventListener('paste', onPasteImage);
  }, [canPublish, showPasteModal, voidModalAdj, ackModalStation]);

  // NẠP TỰ ĐỘNG 2: Kéo giá trực tuyến 1 chạm (ai-market-proxy FETCH_RETAIL_PRICES)
  const handleOnlineSync = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setLoadingAction('ONLINE');
    setErrorBanner('');
    setAutoFillStatus('INFO');
    setAutoFillNotice('Đang kết nối cổng công bố giá bán lẻ trực tuyến (Petrolimex / PVOIL)...');

    try {
      const res = await invokeAiMarketProxy({ action: 'FETCH_RETAIL_PRICES' });
      if (!res.ok || !res.data || !Array.isArray(res.data.items) || res.data.items.length === 0) {
        const reason = res.error || 'Không kéo được giá bán lẻ trực tuyến. Vui lòng dùng Tải ảnh/PDF hoặc Dán tin Zalo.';
        setAutoFillStatus('ERROR');
        setAutoFillNotice(reason);
        showError(reason);
        return;
      }

      applyParsedDataToForm(res.data, 'ONLINE_SYNC');
      setIsAutoFilled(true);
      setSelectedAdjustmentId('DRAFT_PREVIEW');
      setActiveTab('CREATE');

      const secLabel = `${(res.durationMs / 1000).toFixed(1).replace('.', ',')}s`;
      const portalName = res.data.source_portal || 'Petrolimex / PVOIL';
      setAutoFillStatus('SUCCESS');
      setAutoFillNotice(`Đã đồng bộ giá trực tuyến (${portalName} • ${secLabel}) — Vui lòng kiểm tra trước khi Ban hành.`);
      showToast(`Đã kéo dữ liệu giá trực tuyến từ ${portalName} thành công.`);
    } catch (err) {
      const msg = String(err?.message || 'Lỗi kết nối cổng giá trực tuyến').replace(/!+$/g, '');
      setAutoFillStatus('ERROR');
      setAutoFillNotice(`Lỗi kéo giá trực tuyến: ${msg}`);
      showError(`Lỗi kéo giá trực tuyến: ${msg}`);
    } finally {
      setIsSubmitting(false);
      setLoadingAction('');
    }
  };

  // NẠP TỰ ĐỘNG 3: Áp dụng văn bản Zalo paste (Regex offline nhanh, fallback AI khi cần)
  const handleApplyPastedText = async () => {
    if (!pasteRawText.trim() || isSubmitting) return;

    const parsedOffline = parsePastedPriceText(pasteRawText, fuelCatalogOptions);
    const offlineItems = Array.isArray(parsedOffline?.items) ? parsedOffline.items : [];

    if (parsedOffline && offlineItems.length >= 2) {
      applyParsedDataToForm(
        {
          dispatchNumber: parsedOffline.bct_dispatch_no,
          effectiveTime: parsedOffline.effective_time,
          effectiveDate: parsedOffline.effective_date,
          items: offlineItems,
        },
        'TEXT_PARSE'
      );
      setIsAutoFilled(true);
      setSelectedAdjustmentId('DRAFT_PREVIEW');
      setAutoFillStatus('SUCCESS');
      setAutoFillNotice('Đã bóc tách nhanh từ văn bản Zalo — Vui lòng kiểm tra trước khi Ban hành.');
      setShowPasteModal(false);
      setActiveTab('CREATE');
      showToast('Đã nhận diện văn bản tin nhắn Zalo thành công.');
      return;
    }

    // Tin nhắn phức tạp nhiều dòng: chuyển sang ai-market-proxy (PARSE_PRICE_NOTICE)
    setIsSubmitting(true);
    setLoadingAction('ZALO');
    setErrorBanner('');
    setAutoFillStatus('INFO');
    setAutoFillNotice('Đang phân tích tin nhắn Zalo bằng AI...');
    try {
      const res = await invokeAiMarketProxy({
        action: 'PARSE_PRICE_NOTICE',
        rawText: pasteRawText,
        catalogItems: fuelCatalogOptions.map((c) => ({
          item_code: c.item_code,
          item_name: c.item_name,
        })),
      });
      if (!res.ok || !res.data) {
        const msg = res.error || 'Không thể nhận diện nội dung tin nhắn Zalo. Vui lòng kiểm tra lại định dạng.';
        setAutoFillStatus('ERROR');
        setAutoFillNotice(msg);
        showError(msg);
        return;
      }

      applyParsedDataToForm(res.data, 'TEXT_PARSE_AI');
      setIsAutoFilled(true);
      setSelectedAdjustmentId('DRAFT_PREVIEW');
      setShowPasteModal(false);
      setActiveTab('CREATE');

      const secLabel = `${(res.durationMs / 1000).toFixed(1).replace('.', ',')}s`;
      setAutoFillStatus('SUCCESS');
      setAutoFillNotice(
        `Đã bóc tách tin Zalo bằng AI (${res.model || 'AI'} • ${secLabel}) — Vui lòng kiểm tra trước khi Ban hành.`
      );
      showToast('Đã nhận diện văn bản tin nhắn Zalo bằng AI thành công.');
    } catch (err) {
      const msg = String(err?.message || 'Lỗi phân tích tin Zalo').replace(/!+$/g, '');
      setAutoFillStatus('ERROR');
      setAutoFillNotice(msg);
      showError(msg);
    } finally {
      setIsSubmitting(false);
      setLoadingAction('');
    }
  };

  const applyParsedDataToForm = (data, method) => {
    const incomingList = (Array.isArray(data?.items) ? data.items : [])
      .map((x) => {
        const canonical = mapCanonicalFuelCodeFromSchema(x);
        const z1New = Number(x?.region1 ?? x?.zone1_new ?? 0);
        if (!canonical || z1New <= 0) return null;
        return { ...x, _canonicalCode: canonical, _z1New: z1New };
      })
      .filter(Boolean);

    const buildFilledRow = (orig, found) => {
      const z1New = found._z1New;
      const { z1Old: ctxZ1Old, z2Old: ctxZ2Old } = resolveOldPriceForCode(orig.item_code);
      const explicitOldZ1 = Number(found.oldRegion1 ?? found.zone1_old ?? 0);
      const explicitDeltaZ1 =
        found.deltaRegion1 !== null && found.deltaRegion1 !== undefined
          ? Number(found.deltaRegion1)
          : found.zone1_diff !== null && found.zone1_diff !== undefined
            ? Number(found.zone1_diff)
            : null;

      let z1Old = Number(orig.zone1_old || 0) || ctxZ1Old || explicitOldZ1;
      if (!z1Old && explicitDeltaZ1 !== null && Number.isFinite(explicitDeltaZ1)) {
        z1Old = z1New - explicitDeltaZ1;
      }
      if (!z1Old) z1Old = z1New;

      const explicitNewZ2 = Number(found.region2 ?? found.zone2_new ?? 0);
      const z2New = explicitNewZ2 > 0 ? explicitNewZ2 : computeZone2FromZone1(z1New);
      const explicitOldZ2 = Number(found.zone2_old ?? 0);
      const z2Old = Number(orig.zone2_old || 0) || ctxZ2Old || explicitOldZ2 || computeZone2FromZone1(z1Old);

      const z1Diff = z1Old > 0 ? z1New - z1Old : explicitDeltaZ1 || 0;
      const z2Diff = z2Old > 0 ? z2New - z2Old : computeZone2FromZone1(z1New) - computeZone2FromZone1(z1Old);

      return {
        ...orig,
        zone1_old: z1Old,
        zone1_new: z1New,
        zone1_diff: z1Diff,
        zone2_old: z2Old,
        zone2_new: z2New,
        zone2_diff: z2Diff,
        zone2_new_custom: explicitNewZ2 > 0,
      };
    };

    setFormData((prev) => {
      const matchedIncomingCodes = new Set();

      // 1. Cập nhật các dòng đang có trong bảng theo đúng mã mặt hàng
      const updatedExisting = (prev.items || []).map((orig) => {
        const origCode = String(orig.item_code || '').trim().toUpperCase();
        const found = incomingList.find((x) => x._canonicalCode === origCode);
        if (!found) return orig;
        matchedIncomingCodes.add(found._canonicalCode);
        return buildFilledRow(orig, found);
      });

      // 2. Nếu ảnh/văn bản có mặt hàng thuộc Danh mục VTHH (VD: Xăng E10, RON 95-III, RON 95-V) mà bảng chưa có -> tự thêm dòng
      const appendedRows = [];
      for (const found of incomingList) {
        if (matchedIncomingCodes.has(found._canonicalCode)) continue;
        const catOpt = fuelCatalogOptions.find((c) => c.item_code === found._canonicalCode);
        if (!catOpt) continue;
        const { z1Old, z2Old } = resolveOldPriceForCode(catOpt.item_code);
        const baseRow = {
          fuel_category_id: catOpt.id || null,
          item_code: catOpt.item_code,
          item_name: catOpt.item_name,
          zone1_old: z1Old || '',
          zone1_new: '',
          zone1_diff: 0,
          zone2_old: z2Old || '',
          zone2_new: '',
          zone2_diff: 0,
        };
        matchedIncomingCodes.add(found._canonicalCode);
        appendedRows.push(buildFilledRow(baseRow, found));
      }

      // 3. Loại bỏ dòng Xăng E5 RON 92 (công ty chỉ kinh doanh Xăng E10 RON 95-III / 95-V và Dầu DO)
      const finalItems = [...updatedExisting, ...appendedRows].filter((it) => !isRetiredE5Fuel(it));

      const nextDispatchNo = data.dispatchNumber || data.bct_dispatch_no || prev.bct_dispatch_no;
      const nextEffDate = data.effectiveDate || data.effective_date || prev.effective_date || getTodayVN();
      const nextDispatchDate = data.bct_dispatch_date || nextEffDate || prev.bct_dispatch_date;
      const nextEffTime = data.effectiveTime || data.effective_time || prev.effective_time || '15:00';

      return {
        ...prev,
        bct_dispatch_no: nextDispatchNo,
        bct_dispatch_date: nextDispatchDate,
        effective_time: nextEffTime,
        effective_date: nextEffDate,
        source_method: method,
        items: finalItems,
      };
    });
  };

  function mapCanonicalFuelCodeFromSchema(x) {
    if (!x || typeof x !== 'object') return null;
    return mapFuelCodeFromText(x.item_code || x.code, x.item_name || x.name, fuelCatalogOptions);
  }

  // MỞ TỆP CÔNG VĂN GỐC / ẢNH CỘT BƠM QUA SIGNED URL (PRIVATE STORAGE)
  const handleOpenSignedFile = async (storagePath, label = 'tệp đính kèm') => {
    if (!storagePath || openingFileKey) return;
    setOpeningFileKey(storagePath);
    try {
      const { signedUrl, error } = await getPriceNoticeSignedUrl(storagePath, 300);
      if (error || !signedUrl) {
        showError(error || `Không thể mở ${label} — tệp chưa tồn tại hoặc đã bị gỡ trên Storage.`);
        return;
      }
      window.open(signedUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      showError(err?.message || `Không thể tạo liên kết xem ${label}.`);
    } finally {
      setOpeningFileKey('');
    }
  };

  // BAN HÀNH & ĐỒNG BỘ M16 (DIRECTOR / ACCOUNTANT)
  const handlePublishSubmit = async (e) => {
    e.preventDefault();
    if (!canPublish) {
      showError('Chỉ Giám Đốc hoặc Kế Toán Trưởng mới có quyền ban hành Quyết định giá.');
      return;
    }

    const priceValidation = validatePriceAdjustmentItems(formData.items);
    if (!priceValidation.valid) {
      showError(priceValidation.message);
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await publishPriceAdjustment(formData, userProfile, {
        noticeFile: pendingNoticeFile,
      });
      if (res?.success) {
        const effMs = parseEffectiveAtMs({
          effective_date: formData.effective_date,
          effective_time: formData.effective_time,
        });
        const isScheduledFuture = effMs > Date.now();
        showToast(
          isScheduledFuture
            ? `Đã ban hành Quyết định ${res.decisionNo} (Chờ hiệu lực từ ${formData.effective_time} ngày ${formatDateDDMMYYYY(formData.effective_date)}).`
            : `Đã ban hành thành công Quyết định ${res.decisionNo} và đồng bộ đơn giá M16.`
        );
        setPendingNoticeFile(null);
        setIsAutoFilled(false);
        setActiveTab('PREVIEW');
        setSelectedAdjustmentId(res.adjustmentId || res.decisionNo);
      } else {
        showError(res?.message || 'Có lỗi xảy ra khi ban hành.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // THU HỒI (VOIDED) KỲ ĐIỀU HÀNH GIÁ (DIRECTOR / ACCOUNTANT)
  const handleConfirmVoidAdjustment = async () => {
    if (!voidModalAdj || isVoiding) return;
    const reason = voidReason.trim();
    if (!reason) {
      setVoidError('Vui lòng nhập lý do thu hồi kỳ điều hành giá.');
      return;
    }
    setIsVoiding(true);
    setVoidError('');
    try {
      const res = await voidPriceAdjustment(voidModalAdj.id, reason, userProfile);
      if (res?.success) {
        showToast(`Đã thu hồi kỳ điều hành giá ${res.decisionNo || voidModalAdj.decision_no}.`);
        setVoidModalAdj(null);
        setVoidReason('');
        setVoidError('');
      } else {
        const msg = res?.message || 'Không thể thu hồi kỳ điều hành giá.';
        setVoidError(msg);
        showError(msg);
      }
    } finally {
      setIsVoiding(false);
    }
  };

  // XÁC NHẬN ĐỔI GIÁ TRỤ BƠM TẠI TRẠM (STATION_MGR)
  const handleConfirmStationAck = async () => {
    if (!ackModalStation || isUploadingPhoto) return;
    setIsUploadingPhoto(true);
    try {
      let photoPayload = null;
      if (ackPumpPhoto) {
        const compressedBlob =
          typeof compressFieldImage === 'function'
            ? await compressFieldImage(ackPumpPhoto, 1000, 0.7)
            : ackPumpPhoto;

        if (isSupabaseMode()) {
          const baseName = String(ackPumpPhoto.name || 'pump_ack').replace(/\.[^.]+$/, '');
          const mime = compressedBlob?.type || 'image/webp';
          const ext = mime.includes('png') ? 'png' : mime.includes('jpeg') ? 'jpg' : 'webp';
          photoPayload =
            typeof File !== 'undefined'
              ? new File([compressedBlob], `${baseName}.${ext}`, { type: mime })
              : compressedBlob;
        } else if (typeof window !== 'undefined' && window.URL?.createObjectURL && compressedBlob instanceof Blob) {
          photoPayload = window.URL.createObjectURL(compressedBlob);
        }
      }

      const res = await acknowledgePriceChange(
        activeAdjustment.id,
        ackModalStation.station_id,
        userProfile,
        photoPayload
      );
      if (res?.success) {
        showToast(`Đã xác nhận đổi giá trụ bơm tại ${ackModalStation.station_name}.`);
        setAckModalStation(null);
        setAckPumpPhoto(null);
      } else {
        showError(res?.message || 'Không thể xác nhận đổi giá trụ bơm.');
      }
    } catch (err) {
      showError(err?.message || 'Lỗi nén hoặc tải ảnh chụp trụ bơm.');
    } finally {
      setIsUploadingPhoto(false);
    }
  };

  // HÀNH ĐỘNG 1: TẢI ẢNH PNG GỬI ZALO (html-to-image)
  const handleDownloadZaloPNG = async () => {
    if (!zaloCardRef.current) return;
    try {
      const dataUrl = await toPng(zaloCardRef.current, {
        pixelRatio: 3,
        cacheBust: true,
        backgroundColor: '#ffffff',
      });
      const zoneSuffix =
        pngZoneMode === 'ZONE1' ? 'Vung1' : pngZoneMode === 'ZONE2' ? 'Vung2' : 'Vung1_Vung2';
      const link = document.createElement('a');
      link.download = `ThongBaoGia_HaSonPetro_${zoneSuffix}_${activeAdjustment.effective_date?.replace(/-/g, '') || '20261119'}.png`;
      link.href = dataUrl;
      link.click();
      showToast('Đã tải ảnh thông báo giá PNG độ nét cao gửi Zalo thành công.');
    } catch (err) {
      console.error('Lỗi khi xuất ảnh PNG:', err);
      showError('Không thể tạo file ảnh: ' + (err.message || 'Lỗi canvas. Vui lòng thử lại.'));
    }
  };

  // Tải Signed URL con dấu đỏ / chữ ký Giám đốc từ Private Storage để gắn lên mẫu Quyết định A4
  const directorSealPath =
    systemConfig?.companyLegal?.directorSealPath ||
    systemConfig?.companyLegal?.director_seal_path ||
    '';

  useEffect(() => {
    let cancelled = false;
    if (!directorSealPath) {
      setDirectorSealUrl('');
      return () => {
        cancelled = true;
      };
    }
    getDirectorSealSignedUrl(directorSealPath, 300).then((res) => {
      if (!cancelled) setDirectorSealUrl(res?.signedUrl || '');
    });
    return () => {
      cancelled = true;
    };
  }, [directorSealPath]);

  const handleQuickUploadDecisionSeal = async (e) => {
    const file = e.target.files?.[0];
    if (e.target) e.target.value = '';
    if (!file) return;
    setUploadingDecisionSeal(true);
    try {
      const res = await uploadDirectorSealAsset({ file, companyId: userProfile?.company_id });
      if (res?.error || !res?.path) {
        showError(res?.error || 'Không thể tải ảnh mộc đỏ lên kho lưu trữ.');
        return;
      }
      const nextLegal = {
        ...(systemConfig?.companyLegal || {}),
        directorSealPath: res.path,
      };
      updateSystemConfig?.('companyLegal', nextLegal, userProfile);
      const signed = await getDirectorSealSignedUrl(res.path, 300);
      setDirectorSealUrl(signed?.signedUrl || '');
      setShowSealOnDecision(true);
      showToast('Đã gắn ảnh mộc đỏ & chữ ký Giám đốc thành công (đồng bộ với Cài đặt pháp nhân).');
    } catch (err) {
      showError(err?.message || 'Lỗi tải ảnh con dấu.');
    } finally {
      setUploadingDecisionSeal(false);
    }
  };

  const handleDownloadDecisionPNG = async () => {
    if (!decisionSheetRef.current) return;
    try {
      const dataUrl = await toPng(decisionSheetRef.current, {
        pixelRatio: 2.5,
        cacheBust: true,
        backgroundColor: '#ffffff',
      });
      const link = document.createElement('a');
      link.download = `QuyetDinhGia_${(activeAdjustment.decision_no || 'QDDG').replace(/[^a-zA-Z0-9_-]/g, '_')}.png`;
      link.href = dataUrl;
      link.click();
      showToast('Đã tải ảnh Quyết định điều chỉnh giá (PNG) độ nét cao.');
    } catch (err) {
      showError('Không thể xuất ảnh Quyết định: ' + (err?.message || 'Lỗi canvas'));
    }
  };

  // HÀNH ĐỘNG 2: COPY NỘI DUNG CHỮ GỬI ZALO
  const handleCopyZaloText = () => {
    const adj = activeAdjustment;
    const dateFormatted = adj.effective_date
      ? adj.effective_date.split('-').reverse().join('/')
      : '19/11/2026';

    const itemsText = (adj.items || [])
      .map((it, idx) =>
        hasZone2Stations
          ? `${idx + 1}. ${it.item_name}:\n   • Vùng 1: ${formatVND(it.zone1_new)} đ/l (${formatDiff(it.zone1_diff)} đ)\n   • Vùng 2: ${formatVND(it.zone2_new)} đ/l (${formatDiff(it.zone2_diff)} đ)`
          : `${idx + 1}. ${it.item_name}: ${formatVND(it.zone1_new)} đ/l (${formatDiff(it.zone1_diff)} đ)`
      )
      .join('\n');

    const companyLegalName = systemConfig?.companyLegal?.companyName || 'DOANH NGHIỆP XĂNG DẦU';
    const fullMessage = `⛽ ${companyLegalName}
📢 THÔNG BÁO ĐIỀU CHỈNH GIÁ BÁN LẺ XĂNG DẦU
📄 Theo Công văn số: ${adj.bct_dispatch_no || '9846/BCT-TTTN'} của Liên Bộ Công Thương - Tài chính
⏰ Áp dụng từ: ${adj.effective_time || '15h00'} Thứ Năm, ngày ${dateFormatted}

BẢNG GIÁ BÁN LẺ NIÊM YẾT:
${itemsText}

👉 Cửa hàng trưởng các Trạm chốt chỉ số cơ & điện tử trước ${adj.effective_time || '15h00'}, cài đặt đơn giá mới tại trụ bơm EGAS và niêm yết bảng giá công khai.
Trân trọng thông báo.`;

    navigator.clipboard.writeText(fullMessage).then(() => {
      showToast('Đã sao chép nội dung thông báo giá Zalo vào clipboard.');
    });
  };

  const activeStatusMeta = getAdjustmentStatusMeta(activeAdjustment);
  const canVoidActive =
    canPublish &&
    activeAdjustment &&
    activeAdjustment.status === 'PUBLISHED' &&
    activeAdjustment.id !== 'default-active' &&
    activeAdjustment.id !== 'draft-preview';

  return (
    <div className="space-y-[20px]">
      {/* Thông báo phẳng (không bounce / không shadow) */}
      {toastMsg && (
        <div className="px-3 py-2.5 rounded-[var(--radius-md)] bg-[var(--ok-soft)] border border-[var(--line)] text-[var(--ok)] text-[13px] font-medium flex items-center justify-between gap-3 print:hidden">
          <div className="flex items-center gap-2">
            <i className="ph ph-check-circle text-[16px] shrink-0" aria-hidden="true" />
            <span>{toastMsg}</span>
          </div>
          <Button variant="link" size="sm" onClick={() => setToastMsg('')}>
            Đóng
          </Button>
        </div>
      )}

      {errorBanner && (
        <div className="px-3 py-2.5 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)] text-[var(--flame)] text-[13px] font-medium flex items-center justify-between gap-3 print:hidden">
          <div className="flex items-center gap-2">
            <i className="ph ph-warning-circle text-[16px] shrink-0" aria-hidden="true" />
            <span>{errorBanner}</span>
          </div>
          <Button variant="link" size="sm" onClick={() => setErrorBanner('')}>
            Đóng
          </Button>
        </div>
      )}

      {/* HEADER TRANG 1 DÒNG + TAB GẠCH CHÂN PHẲNG --teal */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--line)] pb-3 print:hidden">
        <h1 className="erp-page-title">Điều hành giá</h1>

        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => setActiveTab('PREVIEW')}
            className={`h-[34px] px-1 text-[13px] font-semibold flex items-center gap-1.5 border-b-2 transition-colors cursor-pointer ${
              activeTab === 'PREVIEW'
                ? 'border-[var(--teal)] text-[var(--teal)]'
                : 'border-transparent text-[var(--mute)] hover:text-[var(--ink)]'
            }`}
          >
            <i className="ph ph-eye text-[16px]" aria-hidden="true" /> Xem trước & Bản in
          </button>

          {canPublish && (
            <button
              type="button"
              onClick={() => setActiveTab('CREATE')}
              className={`h-[34px] px-1 text-[13px] font-semibold flex items-center gap-1.5 border-b-2 transition-colors cursor-pointer ${
                activeTab === 'CREATE'
                  ? 'border-[var(--teal)] text-[var(--teal)]'
                  : 'border-transparent text-[var(--mute)] hover:text-[var(--ink)]'
              }`}
            >
              <i className="ph ph-plus-circle text-[16px]" aria-hidden="true" /> Tạo kỳ giá
            </button>
          )}

          <button
            type="button"
            onClick={() => setActiveTab('HISTORY')}
            className={`h-[34px] px-1 text-[13px] font-semibold flex items-center gap-1.5 border-b-2 transition-colors cursor-pointer ${
              activeTab === 'HISTORY'
                ? 'border-[var(--teal)] text-[var(--teal)]'
                : 'border-transparent text-[var(--mute)] hover:text-[var(--ink)]'
            }`}
          >
            <i className="ph ph-clock-counter-clockwise text-[16px]" aria-hidden="true" /> Lịch sử giá
          </button>

          <Button
            variant="secondary"
            size="sm"
            icon={isRefreshing || priceAdjustmentsLoading ? 'ph-spinner' : 'ph-arrows-clockwise'}
            disabled={isRefreshing || priceAdjustmentsLoading}
            onClick={() => handleManualRefresh()}
          >
            {isRefreshing || priceAdjustmentsLoading ? 'Đang đồng bộ...' : 'Làm mới'}
          </Button>
        </div>
      </div>

      {/* BANNER KỲ GIÁ CHỜ HIỆU LỰC (ĐÃ BAN HÀNH NHƯNG CHƯA TỚI GIỜ ÁP DỤNG) */}
      {pendingPriceAdjustment && (
        <div className="px-3.5 py-2.5 rounded-[var(--radius-md)] bg-[var(--fuel-soft)] border border-[var(--fuel)] text-[var(--ink)] text-[13px] flex flex-col sm:flex-row sm:items-center justify-between gap-2 print:hidden">
          <div className="flex items-center gap-2 min-w-0">
            <i className="ph ph-clock-countdown text-[18px] text-[var(--fuel)] shrink-0" aria-hidden="true" />
            <span className="leading-5">
              <b>Kỳ giá chờ hiệu lực:</b>{' '}
              <span className="erp-mono font-semibold">{pendingPriceAdjustment.decision_no}</span> (CV{' '}
              <span className="erp-mono">{pendingPriceAdjustment.bct_dispatch_no}</span>) sẽ tự động kích hoạt lúc{' '}
              <b>
                {pendingPriceAdjustment.effective_time || '15:00'} ngày{' '}
                {formatDateDDMMYYYY(pendingPriceAdjustment.effective_date)}
              </b>
              . Đơn giá bán lẻ M16 hiện giữ nguyên theo kỳ đang áp dụng.
            </span>
          </div>
          {activeAdjustment?.id !== pendingPriceAdjustment.id && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setSelectedAdjustmentId(pendingPriceAdjustment.id);
                setActiveTab('PREVIEW');
              }}
            >
              Xem kỳ chờ hiệu lực
            </Button>
          )}
        </div>
      )}

      {/* BANNER KỲ ĐANG XEM ĐÃ BỊ THU HỒI (VOIDED) */}
      {activeStatusMeta.isVoided && (
        <div className="px-3.5 py-2.5 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)] text-[var(--flame)] text-[13px] flex items-start gap-2 print:hidden">
          <i className="ph ph-prohibit text-[18px] shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-0.5">
            <p className="font-semibold">
              Quyết định {activeAdjustment.decision_no} đã bị thu hồi (VOIDED) và không còn hiệu lực tính giá.
            </p>
            {activeAdjustment.void_reason && (
              <p className="text-[12px] text-[var(--ink)]">
                Lý do: <b>{activeAdjustment.void_reason}</b>
              </p>
            )}
          </div>
        </div>
      )}

      {/* MOBILE SUMMARY CARD (< 768px) */}
      <div className="md:hidden bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] p-[16px] space-y-3 print:hidden">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <Badge tone="teal" variant="soft">
                <span className="erp-mono">{activeAdjustment?.decision_no || 'QĐ-GIÁ'}</span>
              </Badge>
              <Badge tone="neutral" variant="soft">
                {activeAdjustment?.bct_dispatch_no || '9846/BCT'}
              </Badge>
            </div>
            <h3 className="erp-card-title mt-1.5">
              Bảng giá bán lẻ áp dụng {activeAdjustment?.effective_time || '15:00'}
            </h3>
            <span className="text-[11px] leading-4 text-[var(--teal)] font-semibold block">
              Hiệu lực từ {activeAdjustment?.effective_time || '15:00'} ({activeAdjustment?.effective_date ? activeAdjustment.effective_date.split('-').reverse().join('/') : '19/11/2026'})
            </span>
          </div>
          <Badge tone={activeStatusMeta.tone} variant="dot">
            {activeStatusMeta.label}
          </Badge>
        </div>

        {activeAdjustment?.notice_file_path && (
          <Button
            variant="secondary"
            size="sm"
            icon={openingFileKey === activeAdjustment.notice_file_path ? 'ph-spinner' : 'ph-file-pdf'}
            disabled={openingFileKey === activeAdjustment.notice_file_path}
            onClick={() => handleOpenSignedFile(activeAdjustment.notice_file_path, 'công văn gốc')}
          >
            {openingFileKey === activeAdjustment.notice_file_path ? 'Đang mở công văn...' : 'Xem công văn gốc'}
          </Button>
        )}

        <div className="grid grid-cols-2 gap-2 text-[13px]">
          {(activeAdjustment?.items || DEFAULT_FUEL_ITEMS).map((it) => (
            <div
              key={it.item_code}
              className="p-2.5 bg-[var(--surface-muted)] rounded-[var(--radius-md)] border border-[var(--line)] space-y-1"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="font-semibold text-[var(--ink)] text-[12px] truncate" title={it.item_name}>
                  {it.item_name.replace('Xăng ', '').replace('Dầu Điêzen ', 'DO ')}
                </span>
                <Badge
                  tone={it.zone1_diff > 0 ? 'flame' : it.zone1_diff < 0 ? 'ok' : 'neutral'}
                  variant="soft"
                >
                  {formatDiff(it.zone1_diff)}
                </Badge>
              </div>
              <div className="flex items-baseline justify-between pt-0.5 text-[12px]">
                <span className="text-[11px] text-[var(--mute)]">{hasZone2Stations ? 'Vùng 1:' : 'Giá bán lẻ:'}</span>
                <b className="text-[var(--ink)] tabular-nums">{formatVND(it.zone1_new)} ₫</b>
              </div>
              {hasZone2Stations && (
                <div className="flex items-baseline justify-between text-[11px] text-[var(--mute)]">
                  <span>Vùng 2:</span>
                  <b className="tabular-nums text-[var(--ink-2)]">{formatVND(it.zone2_new)} ₫</b>
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2 pt-1">
          <Button variant="primary" size="lg" icon="ph-image" onClick={handleDownloadZaloPNG}>
            Tải ảnh PNG
          </Button>
          <Button variant="secondary" size="lg" icon="ph-copy" onClick={handleCopyZaloText}>
            Copy tin Zalo
          </Button>
        </div>
      </div>

      {/* 4 THẺ GIÁ MẶT HÀNG TRÊN CÙNG (DESKTOP) */}
      <div className="hidden md:grid md:grid-cols-2 lg:grid-cols-4 gap-[16px] print:hidden">
        {(activeAdjustment?.items || DEFAULT_FUEL_ITEMS).map((f) => (
          <div
            key={f.item_code}
            className="p-[16px] bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-[var(--ink)] truncate" title={f.item_name}>
                {f.item_name}
              </span>
              <Badge
                tone={f.zone1_diff > 0 ? 'flame' : f.zone1_diff < 0 ? 'ok' : 'neutral'}
                variant="soft"
              >
                {formatDiff(f.zone1_diff)}
              </Badge>
            </div>

            <div className={`grid ${hasZone2Stations ? 'grid-cols-2' : 'grid-cols-1'} gap-2 pt-2 border-t border-[var(--line)]`}>
              <div>
                <span className="text-[11px] text-[var(--mute)] font-semibold block">
                  {hasZone2Stations ? 'Vùng 1 (TP.HCM)' : 'Giá bán lẻ Vùng 1'}
                </span>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[18px] font-bold text-[var(--ink)] tabular-nums">
                    {formatVND(f.zone1_new)} ₫
                  </span>
                  {!hasZone2Stations && Number(f.zone1_old || 0) > 0 && (
                    <span className="text-[11px] text-[var(--mute)] tabular-nums">
                      Cũ: {formatVND(f.zone1_old)} ₫
                    </span>
                  )}
                </div>
              </div>
              {hasZone2Stations && (
                <div>
                  <span className="text-[11px] text-[var(--mute)] font-semibold block">Vùng 2 (+2%)</span>
                  <span className="text-[18px] font-bold text-[var(--teal)] tabular-nums">
                    {formatVND(f.zone2_new)} ₫
                  </span>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* DẢI CÔNG CỤ NẠP GIÁ NHANH */}
      <div className="p-[16px] bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] space-y-3 print:hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="w-7 h-7 rounded-[var(--radius-md)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center shrink-0">
              <i className="ph ph-lightning text-[16px]" aria-hidden="true" />
            </span>
            <div>
              <h2 className="erp-card-title">Nạp giá nhanh</h2>
              <p className="text-[11px] text-[var(--mute)]">
                Tải ảnh/PDF công văn hoặc dán ảnh trực tiếp (<span className="erp-mono font-semibold">Ctrl+V</span>) — tự khớp theo Danh mục VTHH
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="file"
              ref={fileInputRef}
              accept="image/*,.pdf"
              onChange={handleFileUpload}
              className="hidden"
            />
            <Button
              variant="secondary"
              size="md"
              icon={loadingAction === 'FILE' ? 'ph-spinner' : 'ph-camera'}
              disabled={isSubmitting}
              onClick={() => fileInputRef.current?.click()}
            >
              {loadingAction === 'FILE' ? 'Đang phân tích...' : 'Tải ảnh/PDF'}
            </Button>

            <Button
              variant="secondary"
              size="md"
              icon={loadingAction === 'ONLINE' ? 'ph-spinner' : 'ph-cloud-arrow-down'}
              disabled={isSubmitting}
              onClick={handleOnlineSync}
            >
              {loadingAction === 'ONLINE' ? 'Đang kéo giá...' : 'Kéo giá trực tuyến'}
            </Button>

            <Button
              variant="secondary"
              size="md"
              icon="ph-clipboard-text"
              disabled={isSubmitting}
              onClick={() => setShowPasteModal(true)}
            >
              Dán tin Zalo
            </Button>
          </div>
        </div>

        {autoFillNotice && (
          <div
            className={`p-2.5 rounded-[var(--radius-md)] border text-[13px] font-medium flex items-center justify-between gap-2 ${
              autoFillStatus === 'SUCCESS'
                ? 'bg-[var(--ok-soft)] border-[var(--ok)] text-[var(--ok)]'
                : autoFillStatus === 'ERROR'
                ? 'bg-[var(--flame-soft)] border-[var(--flame)] text-[var(--flame)]'
                : 'bg-[var(--teal-soft)] border-[var(--line)] text-[var(--ink)]'
            }`}
          >
            <span className="flex items-center gap-1.5 min-w-0">
              <i
                className={`ph ${
                  autoFillStatus === 'INFO'
                    ? 'ph-spinner animate-spin text-[var(--teal)]'
                    : autoFillStatus === 'SUCCESS'
                    ? 'ph-check-circle text-[var(--ok)]'
                    : autoFillStatus === 'ERROR'
                    ? 'ph-warning-circle text-[var(--flame)]'
                    : 'ph-info text-[var(--teal)]'
                } text-[16px] shrink-0`}
                aria-hidden="true"
              />
              <span className="break-words">{autoFillNotice}</span>
            </span>
            <Button
              variant="link"
              size="sm"
              onClick={() => {
                setAutoFillNotice('');
                setAutoFillStatus('IDLE');
              }}
            >
              Đóng
            </Button>
          </div>
        )}
      </div>

      {/* TAB 1: XEM TRƯỚC & XUẤT BẢN */}
      {activeTab === 'PREVIEW' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-[16px] py-3 bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] print:hidden">
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => setPreviewSubTab('ZALO_PNG')}
                className={`h-[32px] px-1 text-[13px] font-semibold flex items-center gap-1.5 border-b-2 transition-colors cursor-pointer ${
                  previewSubTab === 'ZALO_PNG'
                    ? 'border-[var(--teal)] text-[var(--teal)]'
                    : 'border-transparent text-[var(--mute)] hover:text-[var(--ink)]'
                }`}
              >
                <i className="ph ph-image text-[16px]" aria-hidden="true" /> Thông báo giá (PNG)
              </button>

              <button
                type="button"
                onClick={() => setPreviewSubTab('A4_DECISION')}
                className={`h-[32px] px-1 text-[13px] font-semibold flex items-center gap-1.5 border-b-2 transition-colors cursor-pointer ${
                  previewSubTab === 'A4_DECISION'
                    ? 'border-[var(--teal)] text-[var(--teal)]'
                    : 'border-transparent text-[var(--mute)] hover:text-[var(--ink)]'
                }`}
              >
                <i className="ph ph-file-text text-[16px]" aria-hidden="true" /> Quyết định (A4)
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={activeStatusMeta.tone} variant="dot">
                {activeStatusMeta.label}
              </Badge>

              {activeAdjustment?.notice_file_path && (
                <Button
                  variant="secondary"
                  size="md"
                  icon={openingFileKey === activeAdjustment.notice_file_path ? 'ph-spinner' : 'ph-file-pdf'}
                  disabled={openingFileKey === activeAdjustment.notice_file_path}
                  onClick={() => handleOpenSignedFile(activeAdjustment.notice_file_path, 'công văn gốc')}
                >
                  {openingFileKey === activeAdjustment.notice_file_path ? 'Đang mở...' : 'Xem công văn gốc'}
                </Button>
              )}

              {canVoidActive && (
                <Button
                  variant="secondary"
                  size="md"
                  icon="ph-prohibit"
                  onClick={() => {
                    setVoidModalAdj(activeAdjustment);
                    setVoidReason('');
                    setVoidError('');
                  }}
                >
                  Thu hồi kỳ giá
                </Button>
              )}

              {previewSubTab === 'ZALO_PNG' ? (
                <>
                  <Button variant="secondary" size="md" icon="ph-copy" onClick={handleCopyZaloText}>
                    Copy tin Zalo
                  </Button>
                  <Button variant="secondary" size="md" icon="ph-printer" onClick={() => window.print()}>
                    In bảng giá
                  </Button>
                </>
              ) : (
                <Button
                  variant="secondary"
                  size="md"
                  icon="ph-folder-open"
                  onClick={() => setPreviewVoucherNo(activeAdjustment.decision_no || 'QĐDG-2611-01')}
                >
                  Xem chứng từ
                </Button>
              )}

              <Button
                variant="primary"
                size="md"
                icon={previewSubTab === 'ZALO_PNG' ? 'ph-download-simple' : 'ph-printer'}
                onClick={previewSubTab === 'ZALO_PNG' ? handleDownloadZaloPNG : () => window.print()}
              >
                {previewSubTab === 'ZALO_PNG' ? 'Tải ảnh PNG' : 'In A4'}
              </Button>
            </div>
          </div>

          {/* -------------------------------------------------------------
              TAB A: THÔNG BÁO ĐIỀU CHỈNH GIÁ BÁN LẺ (PNG GỬI ZALO & IN QUẦY)
              MẪU BẢNG TỐI GIẢN DỄ NHÌN: NỀN TRẮNG + XANH DƯƠNG #4472C4 + SỐ ĐỎ #C00000
              TUYỆT ĐỐI KHÔNG DÙNG NỀN CHỮ CHÌM WATERMARK
             ------------------------------------------------------------- */}
          {previewSubTab === 'ZALO_PNG' && (
            <div className="space-y-3">
              {/* Chọn vùng hiển thị trên bảng giá PNG (chỉ hiện khi công ty có trạm Vùng 2) */}
              {hasZone2Stations && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] print:hidden">
                  <span className="text-[12px] font-semibold text-[var(--mute)]">
                    Hiển thị vùng giá trên ảnh PNG:
                  </span>
                  <div className="inline-flex items-center rounded-lg border border-[var(--line)] bg-[var(--surface-muted)] p-0.5 text-[12px] font-semibold">
                    {[
                      { id: 'ZONE1', label: 'Vùng I' },
                      { id: 'ZONE2', label: 'Vùng II (+2%)' },
                      { id: 'BOTH', label: 'Cả 2 Vùng' },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setPngZoneMode(opt.id)}
                        className={`px-3 py-1 rounded-md transition-colors cursor-pointer ${
                          pngZoneMode === opt.id
                            ? 'bg-[#4472C4] text-white shadow-2xs'
                            : 'text-[var(--ink-2)] hover:text-[var(--ink)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="bg-[var(--surface-muted)] p-4 sm:p-6 rounded-[var(--radius-md)] border border-[var(--line)] overflow-x-auto flex justify-center print:bg-white print:p-0 print:border-none">
                <div
                  ref={zaloCardRef}
                  id="zalo-price-card"
                  className={`w-full ${
                    pngZoneMode === 'BOTH' ? 'max-w-[960px]' : 'max-w-[820px]'
                  } bg-white px-6 sm:px-8 py-6 text-black border border-slate-200 print:border-none`}
                  style={{ fontFamily: "'Times New Roman', Times, Georgia, serif" }}
                >
                  {/* HEADER: LOGO TRÁI + TIÊU ĐỀ CĂN GIỮA PHẢI */}
                  <div className="flex flex-col sm:flex-row items-center gap-4 sm:gap-6 mb-5">
                    <div className="shrink-0 flex items-center justify-center sm:w-[220px]">
                      <BrandLogo size="xl" className="h-14 sm:h-[68px] max-w-[210px] w-auto object-contain" />
                    </div>
                    <div className="flex-1 text-center space-y-0.5">
                      <h2 className="text-[18px] sm:text-[22px] font-bold uppercase tracking-wide text-black leading-snug">
                        {systemConfig?.companyLegal?.companyName || 'CÔNG TY TNHH HÀ SƠN PETRO'}
                      </h2>
                      <h1 className="text-[18px] sm:text-[22px] font-bold uppercase tracking-wide text-black leading-snug">
                        KỲ ĐIỀU CHỈNH GIÁ XĂNG DẦU
                      </h1>
                      <p className="text-[14px] sm:text-[16px] font-bold uppercase text-black leading-snug pt-0.5">
                        CHI TIẾT THAY ĐỔI GIÁ TỪ {activeAdjustment.effective_time || '15:00'} NGÀY{' '}
                        {activeAdjustment.effective_date
                          ? activeAdjustment.effective_date.split('-').reverse().join('/')
                          : '19/11/2026'}
                      </p>
                      <p className="text-[13px] italic text-slate-700 leading-snug pt-0.5">
                        (Theo Công văn số:{' '}
                        <span className="font-semibold not-italic text-black">
                          {String(activeAdjustment.bct_dispatch_no || '9846/BCT-TTTN')
                            .replace(/^(công\s*văn|cv)\s*(số\s*:?\s*)?/i, '')
                            .trim()}
                        </span>
                        {activeAdjustment.decision_no && (
                          <>
                            {' • '}Số QĐ:{' '}
                            <span className="font-semibold not-italic text-black">
                              {activeAdjustment.decision_no}
                            </span>
                          </>
                        )}
                        )
                      </p>
                    </div>
                  </div>

                  {/* BẢNG GIÁ BÁN LẺ CHUẨN MÀU XANH #4472C4 + CHỮ ĐEN + SỐ ĐỎ DỄ NHÌN */}
                  <table className="w-full border-collapse text-black">
                    <thead>
                      <tr>
                        <th
                          colSpan={pngZoneMode === 'BOTH' ? 8 : 5}
                          className="bg-[#4472C4] text-white font-bold uppercase text-center text-[15px] sm:text-[17px] py-2 px-3 border border-[#2F5597] tracking-wide"
                        >
                          GIÁ BÁN LẺ (VNĐ/LÍT)
                        </th>
                      </tr>
                      <tr className="bg-white text-black font-bold text-center text-[14px] sm:text-[15px]">
                        <th
                          rowSpan={2}
                          className="border border-slate-800 px-2 py-2 w-[52px] align-middle uppercase"
                        >
                          STT
                        </th>
                        <th
                          rowSpan={2}
                          className={`border border-slate-800 px-3 py-2 align-middle uppercase ${
                            pngZoneMode === 'BOTH' ? 'min-w-[200px]' : 'min-w-[220px]'
                          }`}
                        >
                          SẢN PHẨM
                        </th>
                        {(pngZoneMode === 'ZONE1' || pngZoneMode === 'BOTH') && (
                          <th
                            colSpan={3}
                            className="border border-slate-800 px-3 py-1.5 uppercase"
                          >
                            VÙNG I
                          </th>
                        )}
                        {(pngZoneMode === 'ZONE2' || pngZoneMode === 'BOTH') && (
                          <th
                            colSpan={3}
                            className="border border-slate-800 px-3 py-1.5 uppercase"
                          >
                            VÙNG II
                          </th>
                        )}
                      </tr>
                      <tr className="bg-white text-black font-bold text-center text-[13px] sm:text-[15px]">
                        {(pngZoneMode === 'ZONE1' || pngZoneMode === 'BOTH') && (
                          <>
                            <th className="border border-slate-800 px-2.5 py-2 uppercase w-[120px]">
                              GIÁ CŨ
                            </th>
                            <th className="border border-slate-800 px-2.5 py-2 uppercase w-[120px]">
                              GIÁ MỚI
                            </th>
                            <th className="border border-slate-800 px-2.5 py-1.5 uppercase leading-tight w-[130px]">
                              TĂNG (+)
                              <br />
                              GIẢM (-)
                            </th>
                          </>
                        )}
                        {(pngZoneMode === 'ZONE2' || pngZoneMode === 'BOTH') && (
                          <>
                            <th className="border border-slate-800 px-2.5 py-2 uppercase w-[120px]">
                              GIÁ CŨ
                            </th>
                            <th className="border border-slate-800 px-2.5 py-2 uppercase w-[120px]">
                              GIÁ MỚI
                            </th>
                            <th className="border border-slate-800 px-2.5 py-1.5 uppercase leading-tight w-[130px]">
                              TĂNG (+)
                              <br />
                              GIẢM (-)
                            </th>
                          </>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {(activeAdjustment?.items || DEFAULT_FUEL_ITEMS).map((it, idx) => (
                        <tr key={it.item_code} className="bg-white">
                          <td className="border border-slate-800 px-2 py-2 text-center font-bold text-[15px] text-black">
                            {idx + 1}
                          </td>
                          <td className="border border-slate-800 px-3 py-2 text-left font-bold text-[15px] text-black">
                            {it.item_name}
                          </td>
                          {(pngZoneMode === 'ZONE1' || pngZoneMode === 'BOTH') && (
                            <>
                              <td className="border border-slate-800 px-3 py-2 text-center text-[16px] font-medium tabular-nums text-[#C00000]">
                                {formatVND(it.zone1_old)}
                              </td>
                              <td className="border border-slate-800 px-3 py-2 text-center text-[16px] font-medium tabular-nums text-[#C00000]">
                                {formatVND(it.zone1_new)}
                              </td>
                              <td
                                className={`border border-slate-800 px-3 py-2 text-center text-[16px] font-medium tabular-nums ${
                                  it.zone1_diff > 0
                                    ? 'text-[#15803D]'
                                    : it.zone1_diff < 0
                                    ? 'text-[#C00000]'
                                    : 'text-slate-600'
                                }`}
                              >
                                {formatDiff(it.zone1_diff)}
                              </td>
                            </>
                          )}
                          {(pngZoneMode === 'ZONE2' || pngZoneMode === 'BOTH') && (
                            <>
                              <td className="border border-slate-800 px-3 py-2 text-center text-[16px] font-medium tabular-nums text-[#C00000]">
                                {formatVND(it.zone2_old)}
                              </td>
                              <td className="border border-slate-800 px-3 py-2 text-center text-[16px] font-medium tabular-nums text-[#C00000]">
                                {formatVND(it.zone2_new)}
                              </td>
                              <td
                                className={`border border-slate-800 px-3 py-2 text-center text-[16px] font-medium tabular-nums ${
                                  it.zone2_diff > 0
                                    ? 'text-[#15803D]'
                                    : it.zone2_diff < 0
                                    ? 'text-[#C00000]'
                                    : 'text-slate-600'
                                }`}
                              >
                                {formatDiff(it.zone2_diff)}
                              </td>
                            </>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  {/* GHI CHÚ & THÔNG TIN LIÊN HỆ CÔNG TY (ĐỒNG BỘ ĐỘNG TỪ CÀI ĐẶT PHÁP NHÂN) */}
                  <div className="mt-3.5 space-y-2.5 text-[12.5px] text-slate-800">
                    <p className="italic leading-relaxed">
                      <span className="font-bold not-italic text-black">Ghi chú:</span> Giá bán lẻ trên đã bao gồm Thuế bảo vệ môi trường và Thuế GTGT (áp dụng xuất hóa đơn điện tử từng lần bán theo Nghị định 70/2025/NĐ-CP).
                    </p>

                    <div className="pt-2.5 border-t-[1.5px] border-[#4472C4] flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-[12.5px] text-slate-800">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                        {systemConfig?.companyLegal?.taxCode && (
                          <span>
                            MST: <b className="text-black">{systemConfig.companyLegal.taxCode}</b>
                          </span>
                        )}
                        {(systemConfig?.companyLegal?.hotline || systemConfig?.companyLegal?.phone) && (
                          <span>
                            Hotline:{' '}
                            <b className="text-[#C00000]">
                              {systemConfig.companyLegal.hotline || systemConfig.companyLegal.phone}
                            </b>
                          </span>
                        )}
                        {systemConfig?.companyLegal?.email && (
                          <span>
                            Email: <b className="text-[#2F5597]">{systemConfig.companyLegal.email}</b>
                          </span>
                        )}
                      </div>
                      {systemConfig?.companyLegal?.address && (
                        <div className="text-slate-700 sm:text-right">
                          Đ/c: <span className="text-black">{systemConfig.companyLegal.address}</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* -------------------------------------------------------------
              TAB B: QUYẾT ĐỊNH ĐIỀU CHỈNH GIÁ A4 (CHUẨN CÔNG VĂN NĐ 30/2020 + LOGO + MỘC ĐỎ)
             ------------------------------------------------------------- */}
          {previewSubTab === 'A4_DECISION' && (
            <div className="space-y-3">
              {/* Thanh công cụ gắn mộc đỏ & xuất Quyết định (ẩn khi in) */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] print:hidden">
                <div className="flex flex-wrap items-center gap-3 text-[12px]">
                  <label className="inline-flex items-center gap-2 font-semibold text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={Boolean(showSealOnDecision && directorSealUrl)}
                      disabled={!directorSealUrl}
                      onChange={(e) => setShowSealOnDecision(e.target.checked)}
                      className="w-4 h-4 rounded accent-[#0F294A] cursor-pointer disabled:opacity-40"
                    />
                    <span>Đóng mộc đỏ khi in</span>
                  </label>

                  {canPublish && (
                    <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-rose-200 bg-rose-50/70 text-rose-800 hover:bg-rose-100/80 font-semibold cursor-pointer transition-colors">
                      <i className={`ph ${uploadingDecisionSeal ? 'ph-spinner animate-spin' : 'ph-stamp'} text-[14px]`} />
                      <span>
                        {uploadingDecisionSeal
                          ? 'Đang tải mộc...'
                          : directorSealUrl
                          ? 'Đổi ảnh mộc đỏ'
                          : 'Tải ảnh mộc đỏ (PNG)'}
                      </span>
                      <input
                        type="file"
                        accept="image/png,image/webp,image/jpeg"
                        onChange={handleQuickUploadDecisionSeal}
                        disabled={uploadingDecisionSeal}
                        className="hidden"
                      />
                    </label>
                  )}

                  {!directorSealUrl && (
                    <span className="text-[11px] text-slate-500">
                      (Mẹo: dùng ảnh con dấu PNG nền trong suốt — lưu bảo mật đồng bộ tại <b>Cài đặt → Pháp nhân</b>)
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon="ph-image"
                    onClick={handleDownloadDecisionPNG}
                  >
                    Tải ảnh PNG
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    icon="ph-printer"
                    onClick={() => window.print()}
                  >
                    In Quyết định (A4)
                  </Button>
                </div>
              </div>

              <div className="bg-[var(--surface-muted)] p-3 sm:p-6 rounded-[var(--radius-md)] border border-[var(--line)] overflow-x-auto print:bg-white print:p-0 print:border-none print:overflow-visible">
                <style>{`
                  @page {
                    size: A4 portrait;
                    margin: 12mm 14mm 12mm 18mm;
                  }
                  @media print {
                    body * { visibility: hidden !important; }
                    #price-decision-a4-sheet,
                    #price-decision-a4-sheet * { visibility: visible !important; }
                    #price-decision-a4-sheet {
                      position: fixed !important;
                      inset: 0 !important;
                      width: 100% !important;
                      max-width: none !important;
                      margin: 0 !important;
                      padding: 0 !important;
                      border: none !important;
                      box-shadow: none !important;
                      background: #ffffff !important;
                      -webkit-print-color-adjust: exact !important;
                      print-color-adjust: exact !important;
                    }
                  }
                `}</style>

                <div
                  id="price-decision-a4-sheet"
                  ref={decisionSheetRef}
                  className="bg-white text-slate-900 mx-auto shadow-sm border border-slate-200 print:border-none print:shadow-none"
                  style={{
                    fontFamily: "'Times New Roman', Times, 'Liberation Serif', serif",
                    width: '100%',
                    maxWidth: '794px',
                    padding: '28px 36px 32px 44px',
                    boxSizing: 'border-box',
                    WebkitPrintColorAdjust: 'exact',
                    printColorAdjust: 'exact',
                  }}
                >
                  {/* DẢI NHẬN DIỆN THƯƠNG HIỆU CÔNG VĂN (LOGO + PHÁP NHÂN + VIỀN MÀU HÀ SƠN PETRO) */}
                  <div className="flex items-center justify-between gap-4 pb-3 border-b-[3px] border-[#0F294A]">
                    <div className="flex items-center gap-3 min-w-0">
                      <BrandLogo size="print" hideIfEmpty className="!h-12 max-w-[110px] shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[14px] font-bold uppercase tracking-wide text-[#0F294A] leading-tight">
                          {systemConfig?.companyLegal?.companyName || 'CÔNG TY TNHH HÀ SƠN PETRO'}
                        </div>
                        <div className="text-[11px] text-slate-600 leading-snug mt-0.5">
                          {systemConfig?.companyLegal?.address && (
                            <div>Đ/c: {systemConfig.companyLegal.address}</div>
                          )}
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                            {systemConfig?.companyLegal?.taxCode && (
                              <span>MST: <b className="text-slate-800">{systemConfig.companyLegal.taxCode}</b></span>
                            )}
                            {systemConfig?.companyLegal?.phone && (
                              <span>ĐT: <b className="text-slate-800">{systemConfig.companyLegal.phone}</b></span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                    <div className="hidden sm:block text-right shrink-0">
                      <span className="inline-block px-2.5 py-0.5 rounded bg-[#0F294A] text-white text-[10px] font-bold uppercase tracking-wider">
                        Văn bản điều hành giá
                      </span>
                    </div>
                  </div>
                  <div className="h-[2px] bg-[#D97706] mb-4" />

                  {/* ĐẦU TRANG 2 CỘT CHUẨN THỂ THỨC NGHỊ ĐỊNH 30/2020/NĐ-CP */}
                  <div className="grid grid-cols-12 gap-3 items-start pb-2 break-inside-avoid">
                    <div className="col-span-5 text-center space-y-1">
                      <p className="font-bold text-[12px] uppercase text-[#0F294A] leading-snug">
                        {systemConfig?.companyLegal?.companyName || 'CÔNG TY TNHH HÀ SƠN PETRO'}
                      </p>
                      <div className="w-28 border-b border-[#0F294A] mx-auto" />
                      <p className="text-[12.5px] text-slate-800 pt-0.5">
                        Số: <b className="text-[#0F294A]">{activeAdjustment.decision_no || 'QĐDG-2611-01'}</b>
                      </p>
                    </div>

                    <div className="col-span-7 text-center space-y-0.5">
                      <p className="font-bold text-[12.5px] uppercase text-slate-900 tracking-tight">
                        CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM
                      </p>
                      <p className="text-[13px] font-bold text-slate-900">
                        Độc lập - Tự do - Hạnh phúc
                      </p>
                      <div className="w-40 border-b border-slate-900 mx-auto" />
                      <p className="text-[12.5px] italic text-slate-700 pt-1.5">
                        TP. Hồ Chí Minh, ngày{' '}
                        {activeAdjustment.effective_date ? activeAdjustment.effective_date.split('-')[2] : '19'} tháng{' '}
                        {activeAdjustment.effective_date ? activeAdjustment.effective_date.split('-')[1] : '11'} năm{' '}
                        {activeAdjustment.effective_date ? activeAdjustment.effective_date.split('-')[0] : '2026'}
                      </p>
                    </div>
                  </div>

                  {/* TIÊU ĐỀ QUYẾT ĐỊNH */}
                  <div className="text-center my-5 space-y-1">
                    <h1 className="text-[19px] font-bold uppercase tracking-widest text-[#0F294A]">
                      QUYẾT ĐỊNH
                    </h1>
                    <p className="text-[13.5px] font-bold text-slate-900">
                      Về việc điều chỉnh giá bán lẻ xăng dầu tại hệ thống Cửa hàng Xăng dầu trực thuộc
                    </p>
                    <div className="w-36 border-b-[1.5px] border-[#D97706] mx-auto pt-1" />
                    <p className="text-[13.5px] font-bold uppercase tracking-wide text-[#0F294A] pt-2.5">
                      GIÁM ĐỐC {systemConfig?.companyLegal?.companyName || 'CÔNG TY TNHH HÀ SƠN PETRO'}
                    </p>
                  </div>

                  {/* PHẦN CĂN CỨ PHÁP LÝ */}
                  <div className="space-y-1.5 text-[13.5px] text-justify leading-[1.55] italic text-slate-800">
                    <p className="indent-6">
                      - Căn cứ Nghị định số 83/2014/NĐ-CP ngày 03/9/2014, Nghị định số 95/2021/NĐ-CP ngày 01/11/2021 và Nghị định số 80/2023/NĐ-CP ngày 17/11/2023 của Chính phủ về kinh doanh xăng dầu;
                    </p>
                    <p className="indent-6">
                      - Căn cứ Công văn số{' '}
                      <b className="text-slate-900 not-italic">
                        {String(activeAdjustment.bct_dispatch_no || '9846/BCT-TTTN')
                          .replace(/^(công\s*văn|cv)\s*(số\s*:?\s*)?/i, '')
                          .trim()}
                      </b>{' '}
                      ngày{' '}
                      <b className="text-slate-900 not-italic">
                        {activeAdjustment.bct_dispatch_date
                          ? activeAdjustment.bct_dispatch_date.split('-').reverse().join('/')
                          : '19/11/2026'}
                      </b>{' '}
                      của Liên Bộ Công Thương – Tài chính về việc điều hành kinh doanh xăng dầu;
                    </p>
                    <p className="indent-6">
                      - Căn cứ Điều lệ tổ chức và hoạt động của{' '}
                      {systemConfig?.companyLegal?.companyName || 'CÔNG TY TNHH HÀ SƠN PETRO'} và tình hình kinh doanh xăng dầu thực tế,
                    </p>
                  </div>

                  <div className="text-center font-bold text-[14px] uppercase tracking-widest my-3.5 text-[#0F294A]">
                    QUYẾT ĐỊNH:
                  </div>

                  {/* NỘI DUNG CÁC ĐIỀU */}
                  <div className="space-y-3 text-[13.5px] leading-[1.55] text-slate-900 text-justify">
                    <p className="indent-6">
                      <b className="text-[#0F294A]">Điều 1.</b> Ban hành giá bán lẻ các mặt hàng xăng dầu áp dụng thống nhất tại hệ thống Cửa hàng Xăng dầu trực thuộc{' '}
                      {systemConfig?.companyLegal?.companyName || 'CÔNG TY TNHH HÀ SƠN PETRO'} kể từ{' '}
                      <b className="text-[#C00000]">
                        {activeAdjustment.effective_time || '15h00'} ngày{' '}
                        {activeAdjustment.effective_date
                          ? activeAdjustment.effective_date.split('-').reverse().join('/')
                          : '19/11/2026'}
                      </b>{' '}
                      chi tiết như sau (Đã bao gồm Thuế BVMT và Thuế GTGT):
                    </p>

                    {/* BẢNG GIÁ CHUYÊN NGHIỆP CÓ MÀU NHẬN DIỆN */}
                    <div className="my-2.5">
                      <table className="w-full table-fixed text-left border-collapse border border-[#0F294A] text-[13px]">
                        <thead>
                          <tr className="bg-[#0F294A] text-white font-bold text-center">
                            <th
                              rowSpan={2}
                              className={`border border-[#0F294A] px-3 py-2 text-left uppercase ${
                                hasZone2Stations ? 'w-[30%]' : 'w-[40%]'
                              }`}
                            >
                              Tên Mặt Hàng
                            </th>
                            <th colSpan={3} className="border border-[#0F294A] px-2 py-1.5 uppercase tracking-wide">
                              Đơn giá Vùng 1 (Đồng/lít)
                            </th>
                            {hasZone2Stations && (
                              <th colSpan={3} className="border border-[#0F294A] px-2 py-1.5 uppercase tracking-wide">
                                Đơn giá Vùng 2 (Đồng/lít)
                              </th>
                            )}
                          </tr>
                          <tr className="bg-[#EBF3FA] text-[#0F294A] font-bold text-center text-[12px]">
                            <th className="border border-[#0F294A] px-2 py-1.5">Giá cũ</th>
                            <th className="border border-[#0F294A] px-2 py-1.5">Giá mới</th>
                            <th className="border border-[#0F294A] px-2 py-1.5">Tăng / Giảm</th>
                            {hasZone2Stations && (
                              <>
                                <th className="border border-[#0F294A] px-2 py-1.5">Giá cũ</th>
                                <th className="border border-[#0F294A] px-2 py-1.5">Giá mới</th>
                                <th className="border border-[#0F294A] px-2 py-1.5">Tăng / Giảm</th>
                              </>
                            )}
                          </tr>
                        </thead>
                        <tbody>
                          {(activeAdjustment?.items || DEFAULT_FUEL_ITEMS).map((it, rowIdx) => (
                            <tr
                              key={it.item_code}
                              className={`break-inside-avoid ${rowIdx % 2 === 1 ? 'bg-[#F8FAFC]' : 'bg-white'}`}
                            >
                              <td className="border border-[#0F294A]/70 px-3 py-2 font-bold text-slate-900">
                                {it.item_name}
                              </td>
                              <td className="border border-[#0F294A]/70 px-2.5 py-2 text-right tabular-nums text-slate-700">
                                {formatVND(it.zone1_old)}
                              </td>
                              <td className="border border-[#0F294A]/70 px-2.5 py-2 text-right tabular-nums font-bold text-[14px] text-[#0F294A]">
                                {formatVND(it.zone1_new)}
                              </td>
                              <td
                                className={`border border-[#0F294A]/70 px-2.5 py-2 text-right tabular-nums font-bold ${
                                  Number(it.zone1_diff) > 0
                                    ? 'text-[#C00000]'
                                    : Number(it.zone1_diff) < 0
                                    ? 'text-[#15803D]'
                                    : 'text-slate-600'
                                }`}
                              >
                                {formatDiff(it.zone1_diff)}
                              </td>
                              {hasZone2Stations && (
                                <>
                                  <td className="border border-[#0F294A]/70 px-2.5 py-2 text-right tabular-nums text-slate-700">
                                    {formatVND(it.zone2_old)}
                                  </td>
                                  <td className="border border-[#0F294A]/70 px-2.5 py-2 text-right tabular-nums font-bold text-[14px] text-[#0F294A]">
                                    {formatVND(it.zone2_new)}
                                  </td>
                                  <td
                                    className={`border border-[#0F294A]/70 px-2.5 py-2 text-right tabular-nums font-bold ${
                                      Number(it.zone2_diff) > 0
                                        ? 'text-[#C00000]'
                                        : Number(it.zone2_diff) < 0
                                        ? 'text-[#15803D]'
                                        : 'text-slate-600'
                                    }`}
                                  >
                                    {formatDiff(it.zone2_diff)}
                                  </td>
                                </>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <p className="indent-6">
                      <b className="text-[#0F294A]">Điều 2.</b> Giao Cửa hàng trưởng các Trạm xăng dầu tổ chức chốt chỉ số đồng hồ cơ &amp; điện tử tại cột bơm ngay trước thời điểm{' '}
                      <b>{activeAdjustment.effective_time || '15h00'}</b> (lập ca cắt đổi giá trên hệ thống M16), thực hiện đổi đơn giá niêm yết tại cột bơm EGAS và bảng giá công khai đúng thời điểm quy định; Phòng Kế toán cập nhật đồng bộ đơn giá hạch toán và kiểm soát hóa đơn điện tử từng lần bán hàng theo Nghị định 70/2025/NĐ-CP.
                    </p>

                    <p className="indent-6">
                      <b className="text-[#0F294A]">Điều 3.</b> Quyết định này có hiệu lực thi hành kể từ thời điểm nêu tại Điều 1. Các Cửa hàng trưởng Trạm xăng dầu trực thuộc, Phòng Kế toán – Tài chính, Phòng Kinh doanh và các bộ phận liên quan chịu trách nhiệm thi hành Quyết định này./.
                    </p>
                  </div>

                  {/* KHỐI NƠI NHẬN & CHỮ KÝ + MỘC ĐỎ GIÁM ĐỐC */}
                  <div className="grid grid-cols-12 gap-4 pt-7 text-[12.5px] break-inside-avoid">
                    <div className="col-span-6 space-y-0.5 text-slate-800">
                      <p className="font-bold italic text-[#0F294A]">Nơi nhận:</p>
                      <p className="text-[11.5px]">- Như Điều 3 (để thực hiện);</p>
                      <p className="text-[11.5px]">- Sở Công Thương (báo cáo);</p>
                      <p className="text-[11.5px]">- Lưu: VT, KT.</p>
                    </div>

                    <div className="col-span-6 text-center">
                      <p className="font-bold uppercase text-[#0F294A] text-[13.5px]">GIÁM ĐỐC</p>
                      <p className="italic text-slate-500 text-[11.5px]">
                        (Ký, ghi rõ họ tên và đóng dấu)
                      </p>
                      <div className="relative h-28 flex items-center justify-center my-1">
                        {showSealOnDecision && directorSealUrl ? (
                          <img
                            src={directorSealUrl}
                            alt="Con dấu và chữ ký Giám đốc"
                            crossOrigin="anonymous"
                            className="max-h-28 max-w-[200px] object-contain mix-blend-multiply select-none"
                          />
                        ) : null}
                      </div>
                      {systemConfig?.companyLegal?.signatories?.director && (
                        <p className="font-bold text-[13.5px] text-slate-900 uppercase">
                          {systemConfig.companyLegal.signatories.director}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* BẢNG TIẾN ĐỘ XÁC NHẬN ĐỔI GIÁ TẠI CÁC TRẠM */}
          <DataTableShell className="print:hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-2">
              <h3 className="erp-card-title flex items-center gap-2">
                <i className="ph ph-gas-pump text-[var(--teal)] text-[16px]" aria-hidden="true" />
                <span>Tiến độ xác nhận đổi giá trụ bơm tại các cửa hàng ({activeAdjustment.decision_no})</span>
              </h3>
              <span className="text-[11px] leading-4 text-[var(--mute)] tabular-nums">
                Áp dụng: {activeAdjustment.effective_time} ngày {activeAdjustment.effective_date}
              </span>
            </div>

            <table className="erp-table">
              <thead>
                <tr>
                  <th>Mã / Tên cửa hàng</th>
                  <th>Vùng giá áp dụng</th>
                  <th>Trạng thái xác nhận</th>
                  <th>Ảnh cột bơm</th>
                  <th className="text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {(activeAdjustment.station_acknowledgements || []).map((ack) => {
                  const ackStKey = String(ack.station_id ?? '');
                  const st = stations.find(
                    (s) =>
                      String(s.id ?? '') === ackStKey ||
                      (ack.station_code && String(s.station_code || s.code || '') === String(ack.station_code))
                  );
                  const isZone2 =
                    Number(st?.region_zone) === 2 ||
                    ack.price_zone === 'ZONE_2' ||
                    st?.price_zone === 'ZONE_2';
                  const allowedIds = Array.isArray(userProfile?.allowed_station_ids)
                    ? userProfile.allowed_station_ids.map(String)
                    : [];
                  const canAck =
                    activeAdjustment?.status === 'PUBLISHED' &&
                    activeAdjustment?.id !== 'default-active' &&
                    (['DIRECTOR', 'ACCOUNTANT'].includes(userProfile?.role_code) ||
                      (userProfile?.role_code === 'STATION_MGR' &&
                        (String(userProfile?.station_id ?? '') === ackStKey || allowedIds.includes(ackStKey))));
                  const hasValidLegacyUrl =
                    typeof ack.pump_photo_url === 'string' && /^(https?:|blob:)/i.test(ack.pump_photo_url);

                  return (
                    <tr key={ack.station_id}>
                      <td>
                        <span className="erp-mono font-semibold text-[var(--ink)]">{ack.station_code}</span>{' '}
                        <span className="text-[var(--ink-2)]">— {ack.station_name}</span>
                      </td>
                      <td>
                        <Badge tone={isZone2 ? 'fuel' : 'teal'} variant="soft">
                          {isZone2 ? 'Vùng 2 (+2%)' : 'Vùng 1 (TP.HCM)'}
                        </Badge>
                      </td>
                      <td>
                        {ack.acknowledged ? (
                          <span className="text-[var(--ok)] font-medium inline-flex items-center gap-1.5 text-[12px]">
                            <i className="ph ph-check-circle text-[14px]" aria-hidden="true" />
                            Đã đổi giá ({ack.acknowledged_by} · {new Date(ack.acknowledged_at).toLocaleTimeString('vi-VN')} {new Date(ack.acknowledged_at).toLocaleDateString('vi-VN')})
                          </span>
                        ) : (
                          <span className="text-[var(--mute)] font-medium inline-flex items-center gap-1.5 text-[12px]">
                            <i className="ph ph-clock text-[14px]" aria-hidden="true" />
                            Chờ Cửa hàng trưởng xác nhận
                          </span>
                        )}
                      </td>
                      <td>
                        {ack.pump_photo_path ? (
                          <button
                            type="button"
                            disabled={openingFileKey === ack.pump_photo_path}
                            onClick={() => handleOpenSignedFile(ack.pump_photo_path, 'ảnh chụp trụ bơm')}
                            className="text-[var(--teal)] hover:underline font-semibold text-[12px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <i
                              className={`ph ${
                                openingFileKey === ack.pump_photo_path ? 'ph-spinner animate-spin' : 'ph-image'
                              } text-[14px]`}
                              aria-hidden="true"
                            />
                            {openingFileKey === ack.pump_photo_path ? 'Đang mở...' : 'Xem ảnh'}
                          </button>
                        ) : hasValidLegacyUrl ? (
                          <a
                            href={ack.pump_photo_url}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[var(--teal)] hover:underline font-semibold text-[12px] inline-flex items-center gap-1"
                          >
                            <i className="ph ph-image text-[14px]" aria-hidden="true" /> Xem ảnh
                          </a>
                        ) : (
                          <span className="text-[var(--mute)] text-[12px]">Chưa đính kèm</span>
                        )}
                      </td>
                      <td className="text-right">
                        {!ack.acknowledged && canAck ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              setAckModalStation(ack);
                              setAckPumpPhoto(null);
                            }}
                          >
                            Xác nhận đổi giá
                          </Button>
                        ) : (
                          <span className="text-[var(--mute)] text-[12px]">
                            {ack.acknowledged ? 'Hoàn tất' : activeStatusMeta.isVoided ? 'Đã thu hồi' : '—'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableShell>
        </div>
      )}

      {/* TAB 2: FORM TẠO KỲ ĐIỀU CHỈNH GIÁ MỚI */}
      {activeTab === 'CREATE' && (
        <form
          onSubmit={handlePublishSubmit}
          className="bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] p-[20px] space-y-5"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[var(--line)]">
            <h2 className="erp-card-title">
              Thiết lập kỳ điều chỉnh giá bán lẻ mới (15:00 Thứ Năm)
            </h2>
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-[var(--mute)]">Nguồn nạp:</span>
              <Badge tone="teal" variant="soft">
                {formData.source_method || 'MANUAL'}
              </Badge>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block erp-label mb-1">Số công văn Bộ Công Thương *</label>
              <input
                type="text"
                required
                value={formData.bct_dispatch_no}
                onChange={(e) => setFormData({ ...formData, bct_dispatch_no: e.target.value })}
                placeholder="VD: 9846/BCT-TTTN"
                className={`erp-input erp-mono w-full font-semibold ${
                  isAutoFilled ? 'border-[var(--ok)]' : ''
                }`}
              />
            </div>

            <div>
              <label className="block erp-label mb-1">Ngày công văn BCT *</label>
              <input
                type="date"
                required
                value={formData.bct_dispatch_date}
                onChange={(e) => setFormData({ ...formData, bct_dispatch_date: e.target.value })}
                className="erp-input w-full"
              />
            </div>

            <div>
              <label className="block erp-label mb-1">Giờ hiệu lực (Mặc định 15:00) *</label>
              <input
                type="time"
                required
                value={formData.effective_time}
                onChange={(e) => setFormData({ ...formData, effective_time: e.target.value })}
                className="erp-input erp-mono w-full"
              />
            </div>

            <div>
              <label className="block erp-label mb-1">Ngày hiệu lực (Thứ Năm) *</label>
              <input
                type="date"
                required
                value={formData.effective_date}
                onChange={(e) => setFormData({ ...formData, effective_date: e.target.value })}
                className="erp-input w-full"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-[var(--ink)]">
                {hasZone2Stations
                  ? 'Bảng giá bán lẻ song song Vùng 1 & Vùng 2 (tự động tính tăng/giảm)'
                  : 'Bảng giá bán lẻ Vùng 1 (tự động tính tăng/giảm)'}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {isAutoFilled && (
                  <Badge tone="ok" variant="soft" icon="ph-check-circle">
                    Đã bóc tách tự động — kiểm tra trước khi ban hành
                  </Badge>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon="ph-plus"
                  disabled={formData.items.length >= fuelCatalogOptions.length}
                  onClick={handleAddFuelRow}
                >
                  Thêm mặt hàng VTHH
                </Button>
              </div>
            </div>

            <DataTableShell>
              <table className="erp-table">
                <thead>
                  <tr>
                    <th rowSpan={2} className="border-r border-[var(--line)] min-w-[230px]">
                      Mặt hàng (Danh mục VTHH)
                    </th>
                    <th colSpan={3} className="text-center border-r border-[var(--line)]">
                      Vùng 1 (TP. Hồ Chí Minh)
                    </th>
                    {hasZone2Stations && (
                      <th colSpan={3} className="text-center border-r border-[var(--line)]">
                        Vùng 2 (Địa bàn xa +2%)
                      </th>
                    )}
                    <th rowSpan={2} className="w-[46px] text-center">
                      Xóa
                    </th>
                  </tr>
                  <tr>
                    <th className="num">Giá cũ</th>
                    <th className="num">Giá mới *</th>
                    <th className="num border-r border-[var(--line)]">Tăng/Giảm</th>
                    {hasZone2Stations && (
                      <>
                        <th className="num">Giá cũ</th>
                        <th className="num">Giá mới *</th>
                        <th className="num border-r border-[var(--line)]">Tăng/Giảm</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {formData.items.map((it, idx) => {
                    const currentCode = String(it.item_code || '').trim().toUpperCase();
                    const usedByOtherRows = new Set(
                      formData.items
                        .filter((_, i) => i !== idx)
                        .map((row) => String(row.item_code || '').trim().toUpperCase())
                    );
                    const hasInCatalog = fuelCatalogOptions.some((c) => c.item_code === currentCode);
                    return (
                      <tr key={`${currentCode}-${idx}`}>
                        <td className="border-r border-[var(--line)]">
                          <select
                            value={currentCode}
                            onChange={(e) => handleSelectRowFuelCode(idx, e.target.value)}
                            className="erp-input w-full font-semibold text-[var(--ink)] text-[13px]"
                          >
                            {!hasInCatalog && currentCode && (
                              <option value={currentCode}>
                                {it.item_name || currentCode} ({currentCode})
                              </option>
                            )}
                            {fuelCatalogOptions.map((opt) => (
                              <option
                                key={opt.item_code}
                                value={opt.item_code}
                                disabled={usedByOtherRows.has(opt.item_code)}
                              >
                                {opt.item_name}
                              </option>
                            ))}
                          </select>
                          <div className="text-[11px] text-[var(--mute)] erp-mono mt-0.5 pl-0.5">
                            Mã: {currentCode}
                          </div>
                        </td>
                        <td>
                          <input
                            type="text"
                            value={formatVND(it.zone1_old)}
                            onChange={(e) => handleItemPriceChange(idx, 'zone1_old', e.target.value)}
                            className="erp-input erp-mono w-full text-right tabular-nums"
                          />
                        </td>
                        <td>
                          <input
                            type="text"
                            required
                            value={formatVND(it.zone1_new)}
                            onChange={(e) => handleItemPriceChange(idx, 'zone1_new', e.target.value)}
                            className={`erp-input erp-mono w-full text-right font-semibold tabular-nums ${
                              isAutoFilled ? 'border-[var(--ok)]' : ''
                            }`}
                          />
                        </td>
                        <td
                          className={`num font-semibold border-r border-[var(--line)] ${
                            it.zone1_diff < 0
                              ? 'text-[var(--ok)]'
                              : it.zone1_diff > 0
                              ? 'text-[var(--flame)]'
                              : 'text-[var(--mute)]'
                          }`}
                        >
                          {formatDiff(it.zone1_diff)}
                        </td>
                        {hasZone2Stations && (
                          <>
                            <td>
                              <input
                                type="text"
                                value={formatVND(it.zone2_old)}
                                onChange={(e) => handleItemPriceChange(idx, 'zone2_old', e.target.value)}
                                className="erp-input erp-mono w-full text-right tabular-nums"
                              />
                            </td>
                            <td>
                              <input
                                type="text"
                                required
                                value={formatVND(it.zone2_new)}
                                onChange={(e) => handleItemPriceChange(idx, 'zone2_new', e.target.value)}
                                className={`erp-input erp-mono w-full text-right font-semibold tabular-nums ${
                                  isAutoFilled ? 'border-[var(--ok)]' : ''
                                }`}
                              />
                            </td>
                            <td
                              className={`num font-semibold border-r border-[var(--line)] ${
                                it.zone2_diff < 0
                                  ? 'text-[var(--ok)]'
                                  : it.zone2_diff > 0
                                  ? 'text-[var(--flame)]'
                                  : 'text-[var(--mute)]'
                              }`}
                            >
                              {formatDiff(it.zone2_diff)}
                            </td>
                          </>
                        )}
                        <td className="text-center">
                          <button
                            type="button"
                            disabled={formData.items.length <= 1}
                            onClick={() => handleRemoveFuelRow(idx)}
                            title="Gỡ mặt hàng này khỏi bảng giá"
                            className="w-7 h-7 rounded-[var(--radius-sm)] text-[var(--mute)] hover:text-[var(--flame)] hover:bg-[var(--flame-soft)] disabled:opacity-30 disabled:pointer-events-none inline-flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <i className="ph ph-trash text-[15px]" aria-hidden="true" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </DataTableShell>
          </div>

          {/* TỆP CÔNG VĂN GỐC LƯU PRIVATE STORAGE (price-notices) */}
          <div className="p-3 rounded-[var(--radius-md)] bg-[var(--surface-muted)] border border-[var(--line)] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 text-[12px]">
              <i className="ph ph-paperclip text-[16px] text-[var(--teal)] shrink-0" aria-hidden="true" />
              {pendingNoticeFile ? (
                <span className="text-[var(--ink)] truncate">
                  Công văn gốc sẽ lưu kho Storage:{' '}
                  <b className="erp-mono">{pendingNoticeFile.name}</b>{' '}
                  <span className="text-[var(--mute)]">({formatFileSize(pendingNoticeFile.size)})</span>
                </span>
              ) : (
                <span className="text-[var(--mute)]">
                  Chưa đính kèm tệp công văn gốc (PDF/Ảnh sẽ tự động lưu khi nạp bằng "Tải ảnh/PDF" hoặc chọn thêm tại đây).
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <input
                type="file"
                ref={noticeAttachInputRef}
                accept="image/*,.pdf"
                onChange={(ev) => {
                  const f = ev.target.files?.[0];
                  if (f) setPendingNoticeFile(f);
                  if (ev.target) ev.target.value = '';
                }}
                className="hidden"
              />
              <Button
                variant="secondary"
                size="sm"
                icon="ph-upload-simple"
                type="button"
                onClick={() => noticeAttachInputRef.current?.click()}
              >
                {pendingNoticeFile ? 'Đổi tệp' : 'Đính kèm công văn'}
              </Button>
              {pendingNoticeFile && (
                <Button variant="link" size="sm" type="button" onClick={() => setPendingNoticeFile(null)}>
                  Bỏ chọn
                </Button>
              )}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-[var(--line)]">
            <Button variant="secondary" size="md" onClick={() => setActiveTab('PREVIEW')}>
              Quay lại Xem trước
            </Button>
            <Button variant="primary" size="md" type="submit" icon="ph-paper-plane-right" disabled={isSubmitting}>
              {isSubmitting ? 'Đang ban hành...' : 'Ban hành quyết định & Đồng bộ M16'}
            </Button>
          </div>
        </form>
      )}

      {/* TAB 3: LỊCH SỬ CÁC KỲ ĐIỀU CHỈNH GIÁ */}
      {activeTab === 'HISTORY' && (
        <DataTableShell>
          <div className="px-4 py-3 border-b border-[var(--line)]">
            <h3 className="erp-card-title">Danh sách hồ sơ điều hành giá đã ban hành</h3>
          </div>

          <div className="divide-y divide-[var(--line)]">
            {priceAdjustments.length === 0 ? (
              <div className="px-4 py-8 text-center text-[13px] text-[var(--mute)]">
                Chưa có kỳ điều hành giá nào được ban hành trên hệ thống.
              </div>
            ) : (
              priceAdjustments.map((adj) => {
                const rowMeta = getAdjustmentStatusMeta(adj);
                return (
                  <div
                    key={adj.id}
                    className={`px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[var(--surface-muted)] transition-colors ${
                      rowMeta.isVoided ? 'opacity-75' : ''
                    }`}
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="teal" variant="soft">
                          <span className="erp-mono">{adj.decision_no}</span>
                        </Badge>
                        <span className="text-[13px] font-semibold text-[var(--ink)]">
                          Công văn {adj.bct_dispatch_no} ({adj.effective_time} ngày {formatDateDDMMYYYY(adj.effective_date) || adj.effective_date})
                        </span>
                        <Badge tone={rowMeta.tone} variant={rowMeta.isEffective || rowMeta.isPending ? 'dot' : 'soft'}>
                          {rowMeta.label}
                        </Badge>
                      </div>
                      <div className="text-[11px] leading-4 text-[var(--mute)]">
                        Người ban hành: <b className="text-[var(--ink-2)]">{adj.published_by}</b> · Nguồn: {adj.source_method || 'MANUAL'} · Đã xác nhận:{' '}
                        <b className="tabular-nums text-[var(--ink)]">
                          {(adj.station_acknowledgements || []).filter((a) => a.acknowledged).length}/
                          {(adj.station_acknowledgements || []).length} trạm
                        </b>
                      </div>
                      {rowMeta.isVoided && adj.void_reason && (
                        <div className="text-[11px] leading-4 text-[var(--flame)]">
                          Lý do thu hồi: <b>{adj.void_reason}</b>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {adj.notice_file_path && (
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={openingFileKey === adj.notice_file_path ? 'ph-spinner' : 'ph-file-pdf'}
                          disabled={openingFileKey === adj.notice_file_path}
                          onClick={() => handleOpenSignedFile(adj.notice_file_path, 'công văn gốc')}
                        >
                          Xem công văn gốc
                        </Button>
                      )}
                      <Button
                        variant="secondary"
                        size="sm"
                        icon="ph-image"
                        onClick={() => {
                          setSelectedAdjustmentId(adj.id);
                          setActiveTab('PREVIEW');
                          setPreviewSubTab('ZALO_PNG');
                        }}
                      >
                        Xem ảnh Zalo
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        icon="ph-file-text"
                        onClick={() => {
                          setSelectedAdjustmentId(adj.id);
                          setActiveTab('PREVIEW');
                          setPreviewSubTab('A4_DECISION');
                        }}
                      >
                        In Quyết định A4
                      </Button>
                      {canPublish && adj.status === 'PUBLISHED' && (
                        <Button
                          variant="secondary"
                          size="sm"
                          icon="ph-prohibit"
                          onClick={() => {
                            setVoidModalAdj(adj);
                            setVoidReason('');
                            setVoidError('');
                          }}
                        >
                          Thu hồi
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </DataTableShell>
      )}

      {/* MODAL DÁN NHANH VĂN BẢN ZALO */}
      {showPasteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#12232B]/40">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-lg w-full border border-[var(--line)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <h3 className="erp-card-title flex items-center gap-2">
                <i className="ph ph-clipboard-text text-[16px] text-[var(--teal)]" aria-hidden="true" />
                <span>Dán nhanh văn bản thông báo giá Zalo</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowPasteModal(false)}
                aria-label="Đóng hộp thoại dán tin Zalo"
                className="w-8 h-8 rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--ink)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" aria-hidden="true" />
              </button>
            </div>

            <div className="p-4 space-y-2">
              <label className="block erp-label">
                Dán nội dung tin nhắn Zalo thông báo giá xăng dầu vào đây
              </label>
              <textarea
                rows={5}
                value={pasteRawText}
                onChange={(e) => setPasteRawText(e.target.value)}
                placeholder="VD: CV 9846/BCT-TTTN ngày 19/11/2026 điều hành giá từ 15h00... Xăng E10 RON 95-III: 19.100... Xăng E10 RON 95-V: 19.500... DO 0,05S: 26.340..."
                className="w-full p-3 border border-[var(--line)] rounded-[var(--radius-md)] text-[13px] erp-mono text-[var(--ink)] bg-[var(--surface-muted)] focus:outline-none focus:border-[var(--teal)]"
              />
              <span className="text-[11px] leading-4 text-[var(--mute)] block">
                Hệ thống nhận diện nhanh bằng Regex offline; nếu tin nhắn phức tạp sẽ tự động phân tích qua AI (`ai-market-proxy`).
              </span>
            </div>

            <div className="px-4 py-3 bg-[var(--surface-muted)] border-t border-[var(--line)] flex justify-end gap-2">
              <Button variant="secondary" size="lg" onClick={() => setShowPasteModal(false)}>
                Hủy
              </Button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleApplyPastedText}
                className="h-[40px] px-4 rounded-[var(--radius-md)] bg-[var(--teal)] hover:bg-[var(--teal-hover)] text-white text-[13px] font-semibold cursor-pointer disabled:opacity-50"
              >
                {loadingAction === 'ZALO' ? 'Đang phân tích AI...' : 'Nhận diện & Điền tự động'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL XÁC NHẬN ĐỔI GIÁ TRỤ BƠM (STATION_MGR) */}
      {ackModalStation && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#12232B]/40">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-md w-full border border-[var(--line)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <h3 className="erp-card-title">Xác nhận đổi giá trụ bơm EGAS</h3>
              <button
                type="button"
                onClick={() => setAckModalStation(null)}
                aria-label="Đóng hộp thoại xác nhận đổi giá"
                className="w-8 h-8 rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--ink)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" aria-hidden="true" />
              </button>
            </div>

            <div className="p-4 space-y-3 text-[13px] text-[var(--ink)]">
              <div className="p-3 rounded-[var(--radius-md)] bg-[var(--teal-soft)] border border-[var(--line)] space-y-1">
                <p>
                  <b>Cửa hàng:</b> {ackModalStation.station_code} - {ackModalStation.station_name}
                </p>
                <p>
                  <b>Kỳ quyết định:</b> {activeAdjustment.decision_no} (Hiệu lực: {activeAdjustment.effective_time} ngày {activeAdjustment.effective_date})
                </p>
              </div>

              <div>
                <label className="block erp-label mb-1">
                  Đính kèm ảnh chụp trụ bơm / bảng LED (Tùy chọn)
                </label>
                <input
                  type="file"
                  ref={photoInputRef}
                  accept="image/*"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) setAckPumpPhoto(f);
                  }}
                  className="w-full text-[12px] text-[var(--ink-2)] file:mr-2 file:py-1.5 file:px-3 file:rounded-[var(--radius-md)] file:border file:border-[var(--line)] file:text-[12px] file:font-semibold file:bg-[var(--surface-muted)] file:text-[var(--ink)]"
                />
                <span className="text-[11px] text-[var(--mute)] block mt-1">
                  Ảnh được tự động nén dưới 100 KB trước khi lưu trữ.
                </span>
              </div>

              <div className="p-2.5 rounded-[var(--radius-md)] bg-[var(--fuel-soft)] border border-[var(--line)] text-[12px] leading-5 text-[var(--ink)]">
                Xác nhận đã chốt công tơ cơ/điện tử trước thời điểm quy định và cài đặt đúng đơn giá mới trên toàn bộ vòi bơm của trạm.
              </div>
            </div>

            <div className="px-4 py-3 bg-[var(--surface-muted)] border-t border-[var(--line)] flex justify-end gap-2">
              <Button variant="secondary" size="lg" onClick={() => setAckModalStation(null)}>
                Đóng
              </Button>
              <button
                type="button"
                disabled={isUploadingPhoto}
                onClick={handleConfirmStationAck}
                className="h-[40px] px-4 rounded-[var(--radius-md)] bg-[var(--teal)] hover:bg-[var(--teal-hover)] text-white text-[13px] font-semibold cursor-pointer disabled:opacity-50"
              >
                {isUploadingPhoto ? 'Đang lưu...' : 'Xác nhận hoàn tất'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL THU HỒI (VOIDED) KỲ ĐIỀU HÀNH GIÁ */}
      {voidModalAdj && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#12232B]/40">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-md w-full border border-[var(--line)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <h3 className="erp-card-title flex items-center gap-2 text-[var(--flame)]">
                <i className="ph ph-prohibit text-[16px]" aria-hidden="true" />
                <span>Thu hồi kỳ điều hành giá</span>
              </h3>
              <button
                type="button"
                onClick={() => {
                  setVoidModalAdj(null);
                  setVoidReason('');
                  setVoidError('');
                }}
                aria-label="Đóng hộp thoại thu hồi kỳ giá"
                className="w-8 h-8 rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--ink)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" aria-hidden="true" />
              </button>
            </div>

            <div className="p-4 space-y-3 text-[13px] text-[var(--ink)]">
              <div className="p-3 rounded-[var(--radius-md)] bg-[var(--surface-muted)] border border-[var(--line)] space-y-1">
                <p>
                  <b>Số Quyết định:</b> <span className="erp-mono">{voidModalAdj.decision_no}</span>
                </p>
                <p>
                  <b>Công văn BCT:</b> <span className="erp-mono">{voidModalAdj.bct_dispatch_no}</span> · Hiệu lực:{' '}
                  {voidModalAdj.effective_time} ngày {formatDateDDMMYYYY(voidModalAdj.effective_date) || voidModalAdj.effective_date}
                </p>
              </div>

              <div>
                <label className="block erp-label mb-1">Lý do thu hồi kỳ giá (Bắt buộc) *</label>
                <textarea
                  rows={3}
                  value={voidReason}
                  onChange={(e) => {
                    setVoidReason(e.target.value);
                    if (voidError) setVoidError('');
                  }}
                  placeholder="VD: Nhập nhầm đơn giá dầu DO 0,05S Vùng 2, ban hành lại quyết định điều chỉnh..."
                  className="w-full p-2.5 border border-[var(--line)] rounded-[var(--radius-md)] text-[13px] text-[var(--ink)] bg-[var(--surface-muted)] focus:outline-none focus:border-[var(--teal)]"
                />
              </div>

              {voidError && (
                <div className="p-2.5 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)] text-[var(--flame)] text-[12px] font-medium flex items-start gap-2">
                  <i className="ph ph-warning-circle text-[16px] shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{voidError}</span>
                </div>
              )}

              <div className="p-2.5 rounded-[var(--radius-md)] bg-[var(--fuel-soft)] border border-[var(--line)] text-[12px] leading-5 text-[var(--ink-2)]">
                Lưu ý: Kỳ giá bị thu hồi sẽ chuyển sang trạng thái <b>VOIDED</b> (ghi nhận Audit Log bất biến). Nếu kỳ giá đã phát sinh chốt ca M16, CSDL sẽ tự động chặn thu hồi.
              </div>
            </div>

            <div className="px-4 py-3 bg-[var(--surface-muted)] border-t border-[var(--line)] flex justify-end gap-2">
              <Button
                variant="secondary"
                size="lg"
                onClick={() => {
                  setVoidModalAdj(null);
                  setVoidReason('');
                  setVoidError('');
                }}
              >
                Đóng
              </Button>
              <button
                type="button"
                disabled={isVoiding || !voidReason.trim()}
                onClick={handleConfirmVoidAdjustment}
                className="h-[40px] px-4 rounded-[var(--radius-md)] bg-[var(--flame)] hover:opacity-90 text-white text-[13px] font-semibold cursor-pointer disabled:opacity-50"
              >
                {isVoiding ? 'Đang thu hồi...' : 'Xác nhận thu hồi'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Drill-Down Xem & In Chứng Từ Kho */}
      <VoucherPreviewModal
        isOpen={Boolean(previewVoucherNo)}
        onClose={() => setPreviewVoucherNo(null)}
        voucherNo={previewVoucherNo}
      />
    </div>
  );
}
