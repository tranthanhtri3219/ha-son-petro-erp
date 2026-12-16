import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { isSupabaseMode } from '../utils/dataMode';
import { compressImageToBase64, extractEdgeInvokeErrorDetail } from '../utils/gcsImageParser';
import { getTodayVN, formatDateVN } from '../utils/vnDate';
import { numberToVietnameseWords } from '../utils/numberToVietnameseWords';
import {
  DEFAULT_DEPOT_OPTIONS,
  DEFAULT_FRANCHISE_SUPPLIER,
  fetchFuelProcurementBundle,
  upsertDiscountScheduleRemote,
  createFuelRequisitionRemote,
  updateFuelRequisitionStatusRemote,
  createFuelPurchaseOrderRemote,
  updateFuelPurchaseOrderStatusRemote,
  createPaymentRequestLinkedRemote,
  generateNextOrderNo,
  generateNextRequisitionNo,
} from '../services/fuelProcurementService';
import ProcurementPrintModal from './ProcurementPrintTemplates';
import { Badge, Button, DataTableShell, EmptyState } from './ui/IndustrialUI';

const formatVND = (val) => Math.round(Number(val || 0)).toLocaleString('vi-VN');

const isFuelCatalogItem = (item) => {
  if (!item || item.is_active === false) return false;
  const code = String(item.item_code || item.code || '').trim().toUpperCase();
  const name = String(item.item_name || item.name || '').trim().toUpperCase();
  const type = String(item.item_type || '').trim().toUpperCase();
  if (!code || code.startsWith('DV-') || code.startsWith('CCDC-') || type === 'DICH_VU' || type === 'CCDC') {
    return false;
  }
  // Công ty không kinh doanh Xăng E5 RON 92 (chỉ dùng Xăng E10 RON 95-III / 95-V và Dầu DO)
  if (/\bE5\b|E5[_-]?RON|RON\s*92|RON92|XANG-E5/.test(`${code} ${name}`)) return false;
  if (/^(RON|E10|DO[_-]|DIEZEL|DIESEL|XANG|DAU)/i.test(code)) return true;
  const group = String(item.item_group || '').toUpperCase();
  return group.includes('XĂNG DẦU') || group.includes('XANG DAU') || Number(item.env_tax_per_unit || 0) > 0;
};

const ORDER_STATUS_META = {
  DRAFT: { label: 'Nháp', tone: 'neutral' },
  SENT: { label: 'Đã gửi đầu mối', tone: 'teal' },
  DELIVERING: { label: 'Đang giao xe bồn', tone: 'fuel' },
  RECEIVED: { label: 'Đã nhận đủ hàng', tone: 'ok' },
  CANCELLED: { label: 'Đã hủy', tone: 'flame' },
};

const REQ_STATUS_META = {
  DRAFT: { label: 'Nháp', tone: 'neutral' },
  PENDING: { label: 'Chờ duyệt', tone: 'fuel' },
  APPROVED: { label: 'Đã duyệt', tone: 'ok' },
  REJECTED: { label: 'Từ chối', tone: 'flame' },
  CONVERTED: { label: 'Đã lên ĐĐH', tone: 'teal' },
};

export default function FuelProcurementTab({ onOpenRequestsTab }) {
  const { userProfile } = useAuth();
  const {
    itemsCatalog = [],
    stations = [],
    partners = [],
    systemConfig,
    currentRetailPrices = {},
    priceAdjustments = [],
    refreshStationOperations,
  } = useData();

  const companyId = userProfile?.company_id || null;
  const roleCode = String(userProfile?.role_code || 'SALES').toUpperCase();
  const canApprove = roleCode === 'DIRECTOR' || roleCode === 'ACCOUNTANT';
  const canCreate = ['DIRECTOR', 'ACCOUNTANT', 'SALES', 'STATION_MGR'].includes(roleCode);

  const [subTab, setSubTab] = useState('orders'); // 'orders' | 'requisitions' | 'discounts'
  const [loading, setLoading] = useState(false);
  const [discounts, setDiscounts] = useState([]);
  const [requisitions, setRequisitions] = useState([]);
  const [orders, setOrders] = useState([]);
  const [banner, setBanner] = useState(null); // { type: 'ok' | 'err', text: string }

  // Print modal state
  const [printState, setPrintState] = useState(null); // { docType, record, stationName }

  // Modal Lập Đề xuất mua hàng / Đơn đặt hàng / Đề nghị thanh toán
  const [orderModal, setOrderModal] = useState(null);
  const [reqModal, setReqModal] = useState(null);
  const [dnttModal, setDnttModal] = useState(null);
  const [isSaving, setIsSaving] = useState(false);

  // Bảng Chiết khấu ngày (nhập tay + AI dán ảnh/Zalo)
  const [discDate, setDiscDate] = useState(() => getTodayVN());
  const [discDepot, setDiscDepot] = useState(DEFAULT_DEPOT_OPTIONS[0]);
  const [discZone, setDiscZone] = useState(1);
  const [discNote, setDiscNote] = useState('');
  const [discRows, setDiscRows] = useState([]);
  const [discZaloText, setDiscZaloText] = useState('');
  const [showDiscZalo, setShowDiscZalo] = useState(false);
  const [isParsingDisc, setIsParsingDisc] = useState(false);
  const discFileInputRef = useRef(null);

  const notify = (text, type = 'ok') => {
    setBanner({ text, type });
    setTimeout(() => setBanner(null), 6000);
  };

  // Danh mục xăng dầu thật từ Danh mục VTHH (loại bỏ E5 khỏi gợi ý mặc định nếu công ty có E10/RON95)
  const fuelCatalog = useMemo(() => {
    const raw =
      Array.isArray(itemsCatalog) && itemsCatalog.length > 0
        ? itemsCatalog
        : Array.isArray(systemConfig?.fuelCategories)
          ? systemConfig.fuelCategories
          : [];
    const list = raw
      .filter(isFuelCatalogItem)
      .map((it) => ({
        id: it.id || null,
        item_code: String(it.item_code || it.code || '').trim().toUpperCase(),
        item_name: String(it.item_name || it.name || it.item_code || '').trim(),
        unit: it.unit || 'Lít',
        retail_price_zone1: Number(it.retail_price_zone1 ?? it.zone1_price ?? 0),
        retail_price_zone2: Number(it.retail_price_zone2 ?? it.zone2_price ?? 0),
      }));
    const uniq = new Map();
    list.forEach((it) => {
      if (it.item_code && !uniq.has(it.item_code)) uniq.set(it.item_code, it);
    });
    return Array.from(uniq.values()).sort((a, b) => a.item_code.localeCompare(b.item_code));
  }, [itemsCatalog, systemConfig?.fuelCategories]);

  // Tìm NCC mặc định Petrolimex Sài Gòn từ danh mục đối tác
  const defaultSupplier = useMemo(() => {
    const found = (Array.isArray(partners) ? partners : []).find((p) => {
      const name = String(p?.partner_name || p?.name || p?.company_name || '').toUpperCase();
      return name.includes('PETROLIMEX') && (name.includes('SAI GON') || name.includes('SÀI GÒN'));
    }) || (Array.isArray(partners) ? partners : []).find((p) =>
      String(p?.partner_name || p?.name || '').toUpperCase().includes('PETROLIMEX')
    );
    return {
      id: found?.id || null,
      name: found?.partner_name || found?.name || DEFAULT_FRANCHISE_SUPPLIER,
      bankAccount: found?.bank_account_no || found?.bank_account || '',
      bankName: found?.bank_name || '',
    };
  }, [partners]);

  // Tra giá bán lẻ hiện hành theo mã mặt hàng & vùng (1 | 2) từ Điều hành giá -> fuel_categories
  const resolveRetailPrice = useCallback(
    (itemCode, zone = 1) => {
      const code = String(itemCode || '').trim().toUpperCase();
      const latestPub = (Array.isArray(priceAdjustments) ? priceAdjustments : []).find(
        (p) => p?.status === 'PUBLISHED' && Array.isArray(p.items) && p.items.length > 0
      );
      const fromAdj = latestPub?.items?.find((it) => String(it.item_code || '').toUpperCase() === code);
      if (fromAdj) {
        const p = Number(zone === 2 ? fromAdj.zone2_new : fromAdj.zone1_new) || 0;
        if (p > 0) return p;
      }
      const fromCat = fuelCatalog.find((c) => c.item_code === code);
      if (fromCat) {
        const p = Number(zone === 2 ? fromCat.retail_price_zone2 : fromCat.retail_price_zone1) || 0;
        if (p > 0) return p;
      }
      const rp = currentRetailPrices || {};
      const suffix = zone === 2 ? '_ZONE2' : '_ZONE1';
      if (Number(rp[`${code}${suffix}`] || rp[code] || 0) > 0) {
        return Number(rp[`${code}${suffix}`] || rp[code]);
      }
      if (code.includes('0001S')) return Number(rp[`DO_0001S${suffix}`] || rp.DO_0001S || 0);
      if (code.includes('005S')) return Number(rp[`DO_005S${suffix}`] || rp.DO_005S || 0);
      if (code.includes('RON95-E10-V') || code.includes('RON95-M5') || code === 'RON95_V' || code === 'RON95-V') {
        return Number(rp[`RON95_V${suffix}`] || rp.RON95_V || 0);
      }
      if (code.includes('RON95') || code.includes('E10')) return Number(rp[`RON95_III${suffix}`] || rp.RON95_III || 0);
      return 0;
    },
    [priceAdjustments, fuelCatalog, currentRetailPrices]
  );

  // Tải dữ liệu từ Supabase
  const loadData = useCallback(async () => {
    if (!companyId) return;
    setLoading(true);
    try {
      const res = await fetchFuelProcurementBundle({ companyId });
      if (res.error) {
        notify(`Lỗi tải dữ liệu đặt hàng: ${res.error}`, 'err');
      } else {
        setDiscounts(res.discounts || []);
        setRequisitions(res.requisitions || []);
        setOrders(res.orders || []);
      }
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Bảng chiết khấu mới nhất đang hiệu lực
  const latestDiscount = useMemo(() => {
    if (!Array.isArray(discounts) || discounts.length === 0) return null;
    const today = getTodayVN();
    return discounts.find((d) => String(d.effective_date || '').slice(0, 10) === today) || discounts[0];
  }, [discounts]);

  // Map chiết khấu nhanh theo item_code
  const activeDiscountByCode = useMemo(() => {
    const map = new Map();
    const list = Array.isArray(latestDiscount?.items) ? latestDiscount.items : [];
    list.forEach((it) => {
      const code = String(it?.item_code || '').trim().toUpperCase();
      if (code) map.set(code, it);
    });
    return map;
  }, [latestDiscount]);

  // Khởi tạo bảng nhập CK theo Danh mục VTHH
  useEffect(() => {
    if (fuelCatalog.length === 0) return;
    const existingForDate = discounts.find(
      (d) => String(d.effective_date || '').slice(0, 10) === discDate && d.depot_name === discDepot
    );
    const existingMap = new Map();
    (Array.isArray(existingForDate?.items) ? existingForDate.items : []).forEach((it) => {
      existingMap.set(String(it.item_code || '').toUpperCase(), it);
    });
    setDiscRows(
      fuelCatalog.map((cat) => {
        const saved = existingMap.get(cat.item_code);
        const retail = Number(saved?.retail_price || 0) || resolveRetailPrice(cat.item_code, discZone);
        const ck = Number(saved?.discount_per_liter || 0);
        return {
          item_code: cat.item_code,
          item_name: cat.item_name,
          retail_price: retail,
          discount_per_liter: ck,
          net_unit_price: retail > 0 ? Math.max(0, retail - ck) : Number(saved?.net_unit_price || 0),
        };
      })
    );
    setDiscNote(existingForDate?.note || '');
  }, [fuelCatalog, discounts, discDate, discDepot, discZone, resolveRetailPrice]);

  // ===========================================================================
  // AI OCR BẢNG CHIẾT KHẤU (DÁN ẢNH CTRL+V / TẢI ẢNH / TIN ZALO)
  // ===========================================================================
  const parseDiscountWithAi = async ({ file = null, rawText = '' }) => {
    if (isParsingDisc) return;
    if (!isSupabaseMode() || !isSupabaseConfigured || !supabase?.functions?.invoke) {
      notify('Chế độ Local không kết nối AI — vui lòng nhập tay bảng chiết khấu.', 'err');
      return;
    }
    setIsParsingDisc(true);
    try {
      let fileBase64 = '';
      let mimeType = 'image/jpeg';
      if (file) {
        fileBase64 = await compressImageToBase64(file);
      }
      const { data: sess } = await supabase.auth.getSession();
      const accessToken = sess?.session?.access_token;
      const { data, error } = await supabase.functions.invoke('ai-market-proxy', {
        body: {
          action: 'PARSE_DISCOUNT_NOTICE',
          fileBase64: fileBase64 || undefined,
          mimeType: fileBase64 ? mimeType : undefined,
          rawText: rawText || undefined,
          catalogItems: fuelCatalog.map((c) => ({ item_code: c.item_code, item_name: c.item_name })),
        },
        ...(accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {}),
      });
      if (error || !data?.ok || !data?.data) {
        const detail = await extractEdgeInvokeErrorDetail(error, data);
        notify(`Không đọc được bảng CK: ${detail.message}`, 'err');
        return;
      }
      const parsed = data.data;
      if (parsed.effectiveDate) setDiscDate(parsed.effectiveDate);
      if (parsed.depotName) setDiscDepot(parsed.depotName);
      const parsedMap = new Map();
      (Array.isArray(parsed.items) ? parsed.items : []).forEach((it) => {
        parsedMap.set(String(it.item_code || '').toUpperCase(), it);
      });
      setDiscRows((prev) =>
        prev.map((row) => {
          const hit = parsedMap.get(row.item_code);
          if (!hit) return row;
          const retail = Number(row.retail_price || 0) || resolveRetailPrice(row.item_code, discZone);
          let ck = Number(hit.discount_per_liter || 0);
          let net = Number(hit.net_unit_price || 0);
          if (ck <= 0 && net > 0 && retail > net) ck = retail - net;
          if (net <= 0 && retail > 0) net = Math.max(0, retail - ck);
          return { ...row, retail_price: retail, discount_per_liter: ck, net_unit_price: net };
        })
      );
      setShowDiscZalo(false);
      setDiscZaloText('');
      notify(`AI đã bóc tách bảng chiết khấu (${parsed.items?.length || 0} mặt hàng). Kiểm tra lại rồi bấm Lưu bảng CK.`);
    } catch (err) {
      notify(`Lỗi đọc bảng CK: ${err?.message || 'Không xác định'}`, 'err');
    } finally {
      setIsParsingDisc(false);
    }
  };

  // Dán ảnh bảng CK trực tiếp bằng Ctrl+V khi đang mở subTab 'discounts'
  const parseDiscountRef = useRef(parseDiscountWithAi);
  parseDiscountRef.current = parseDiscountWithAi;

  useEffect(() => {
    if (subTab !== 'discounts' || orderModal || reqModal || dnttModal) return undefined;
    const onPaste = (ev) => {
      const items = ev.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i += 1) {
        if (items[i].kind === 'file' && String(items[i].type || '').startsWith('image/')) {
          const f = items[i].getAsFile();
          if (f) {
            ev.preventDefault();
            parseDiscountRef.current({ file: f });
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [subTab, orderModal, reqModal, dnttModal]);

  const handleSaveDiscountSchedule = async () => {
    if (!companyId || isSaving) return;
    setIsSaving(true);
    try {
      const cleanItems = discRows.map((r) => {
        const retail = Math.max(0, Math.round(Number(r.retail_price || 0)));
        const ck = Math.max(0, Math.round(Number(r.discount_per_liter || 0)));
        return {
          item_code: r.item_code,
          item_name: r.item_name,
          retail_price: retail,
          discount_per_liter: ck,
          net_unit_price: retail > 0 ? Math.max(0, retail - ck) : Math.max(0, Math.round(Number(r.net_unit_price || 0))),
        };
      });
      const res = await upsertDiscountScheduleRemote({
        companyId,
        supplierId: defaultSupplier.id,
        supplierName: defaultSupplier.name,
        depotName: discDepot,
        effectiveDate: discDate,
        priceZone: discZone,
        items: cleanItems,
        sourceMethod: 'MANUAL',
        note: discNote,
        user: userProfile,
      });
      if (res.error) {
        notify(`Không thể lưu bảng CK: ${res.error}`, 'err');
      } else {
        notify(`Đã lưu bảng chiết khấu ngày ${formatDateVN(discDate)} (${discDepot}).`);
        await loadData();
      }
    } finally {
      setIsSaving(false);
    }
  };

  // ===========================================================================
  // TẠO ĐỀ XUẤT MUA HÀNG / ĐƠN ĐẶT HÀNG / ĐỀ NGHỊ THANH TOÁN
  // ===========================================================================
  const buildDefaultLineRow = (codeOverride = null) => {
    const preferredOrder = ['DO-005S-M2', 'RON95-E10-M3', 'RON95_III', 'DO-0001S-M5', 'RON95-E10-V', 'RON95-M5'];
    const cat =
      (codeOverride && fuelCatalog.find((c) => c.item_code === codeOverride)) ||
      fuelCatalog.find((c) => preferredOrder.includes(c.item_code)) ||
      fuelCatalog[0] || { item_code: 'DO-005S-M2', item_name: 'Dầu Điêzen 0,05S-II', unit: 'Lít' };
    const disc = activeDiscountByCode.get(cat.item_code);
    const retail = Number(disc?.retail_price || 0) || resolveRetailPrice(cat.item_code, 1);
    const ck = Number(disc?.discount_per_liter || 0);
    const unitPrice = retail > 0 ? Math.max(0, retail - ck) : Number(disc?.net_unit_price || 0);
    return {
      item_code: cat.item_code,
      item_name: cat.item_name,
      unit: cat.unit || 'Lít',
      quantity_liters: 16000,
      retail_price: retail,
      discount_per_liter: ck,
      unit_price: unitPrice,
      line_total: 16000 * unitPrice,
    };
  };

  const openNewOrderModal = (fromRequisition = null) => {
    const today = getTodayVN();
    const initialItems =
      fromRequisition && Array.isArray(fromRequisition.items) && fromRequisition.items.length > 0
        ? fromRequisition.items.map((it) => ({ ...it }))
        : [
            buildDefaultLineRow('DO-005S-M2'),
            ...(fuelCatalog.some((c) => c.item_code === 'RON95-E10-M3')
              ? [{ ...buildDefaultLineRow('RON95-E10-M3'), quantity_liters: 4000, line_total: 4000 * buildDefaultLineRow('RON95-E10-M3').unit_price }]
              : []),
          ];

    setOrderModal({
      requisition_id: fromRequisition?.id || null,
      discount_schedule_id: fromRequisition?.discount_schedule_id || latestDiscount?.id || null,
      order_no: generateNextOrderNo(today, orders),
      order_date: today,
      delivery_date: fromRequisition?.expected_delivery_date || today,
      station_id: fromRequisition?.station_id || stations?.[0]?.id || '',
      supplier_id: fromRequisition?.supplier_id || defaultSupplier.id || '',
      supplier_name: fromRequisition?.supplier_name || defaultSupplier.name,
      depot_name: fromRequisition?.depot_name || latestDiscount?.depot_name || DEFAULT_DEPOT_OPTIONS[0],
      vehicle_info: 'Thông báo khi nhận hàng',
      receiver_info: 'Thông báo khi nhận hàng',
      payment_terms: 'Theo thỏa thuận giữa hai bên',
      note: fromRequisition ? `Lập từ Đề xuất mua hàng ${fromRequisition.requisition_no}` : '',
      items: initialItems,
    });
  };

  const openNewReqModal = () => {
    const today = getTodayVN();
    setReqModal({
      requisition_no: generateNextRequisitionNo(today, requisitions),
      requisition_date: today,
      expected_delivery_date: today,
      station_id: stations?.[0]?.id || '',
      supplier_id: defaultSupplier.id || '',
      supplier_name: defaultSupplier.name,
      depot_name: latestDiscount?.depot_name || DEFAULT_DEPOT_OPTIONS[0],
      discount_schedule_id: latestDiscount?.id || null,
      reason: 'Nhập bổ sung tồn bồn phục vụ kinh doanh tại cửa hàng',
      items: [buildDefaultLineRow('DO-005S-M2')],
    });
  };

  const updateModalLineItem = (setter, idx, patch) => {
    setter((prev) => {
      if (!prev) return prev;
      const next = [...prev.items];
      const curr = { ...next[idx], ...patch };
      if (patch.item_code !== undefined) {
        const cat = fuelCatalog.find((c) => c.item_code === patch.item_code);
        const disc = activeDiscountByCode.get(patch.item_code);
        const retail = Number(disc?.retail_price || 0) || resolveRetailPrice(patch.item_code, 1);
        const ck = Number(disc?.discount_per_liter || 0);
        curr.item_name = cat?.item_name || patch.item_code;
        curr.unit = cat?.unit || 'Lít';
        curr.retail_price = retail;
        curr.discount_per_liter = ck;
        curr.unit_price = retail > 0 ? Math.max(0, retail - ck) : Number(disc?.net_unit_price || 0);
      } else if (patch.retail_price !== undefined || patch.discount_per_liter !== undefined) {
        const retail = Math.max(0, Math.round(Number(curr.retail_price || 0)));
        const ck = Math.max(0, Math.round(Number(curr.discount_per_liter || 0)));
        curr.unit_price = Math.max(0, retail - ck);
      }
      curr.quantity_liters = Math.max(0, Math.round(Number(curr.quantity_liters || 0)));
      curr.unit_price = Math.max(0, Math.round(Number(curr.unit_price || 0)));
      curr.line_total = curr.quantity_liters * curr.unit_price;
      next[idx] = curr;
      return { ...prev, items: next };
    });
  };

  const handleSubmitOrder = async (e) => {
    e.preventDefault();
    if (!orderModal || isSaving) return;
    setIsSaving(true);
    try {
      const res = await createFuelPurchaseOrderRemote({
        companyId,
        stationId: orderModal.station_id || null,
        requisitionId: orderModal.requisition_id || null,
        discountScheduleId: orderModal.discount_schedule_id || null,
        orderNo: orderModal.order_no,
        orderDate: orderModal.order_date,
        supplierId: orderModal.supplier_id || null,
        supplierName: orderModal.supplier_name,
        depotName: orderModal.depot_name,
        vehicleInfo: orderModal.vehicle_info,
        receiverInfo: orderModal.receiver_info,
        deliveryDate: orderModal.delivery_date,
        paymentTerms: orderModal.payment_terms,
        items: orderModal.items,
        note: orderModal.note,
        status: 'SENT',
        user: userProfile,
      });
      if (res.error || !res.data) {
        notify(`Lỗi tạo Đơn đặt hàng: ${res.error || 'Không xác định'}`, 'err');
        return;
      }
      setOrderModal(null);
      notify(`Đã tạo Đơn đặt hàng ${res.data.order_no}.`);
      await loadData();
      setPrintState({ docType: 'ORDER', record: res.data });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSubmitRequisition = async (e) => {
    e.preventDefault();
    if (!reqModal || isSaving) return;
    setIsSaving(true);
    try {
      const res = await createFuelRequisitionRemote({
        companyId,
        stationId: reqModal.station_id || null,
        requisitionNo: reqModal.requisition_no,
        requisitionDate: reqModal.requisition_date,
        supplierId: reqModal.supplier_id || null,
        supplierName: reqModal.supplier_name,
        depotName: reqModal.depot_name,
        expectedDeliveryDate: reqModal.expected_delivery_date,
        discountScheduleId: reqModal.discount_schedule_id || null,
        items: reqModal.items,
        reason: reqModal.reason,
        user: userProfile,
      });
      if (res.error || !res.data) {
        notify(`Lỗi tạo Đề xuất mua hàng: ${res.error || 'Không xác định'}`, 'err');
        return;
      }
      setReqModal(null);
      notify(`Đã lập Đề xuất mua hàng ${res.data.requisition_no}.`);
      await loadData();
    } finally {
      setIsSaving(false);
    }
  };

  const openPaymentRequestFromOrder = (order) => {
    const items = Array.isArray(order?.items) ? order.items : [];
    const total = Number(order?.total_amount || 0);
    const partnerRec = (partners || []).find(
      (p) =>
        (order.supplier_id && String(p.id) === String(order.supplier_id)) ||
        String(p.partner_name || p.name || '').toUpperCase() === String(order.supplier_name || '').toUpperCase()
    );
    setDnttModal({
      purchase_order_id: order.id,
      purchase_order_no: order.order_no,
      station_id: order.station_id || null,
      partner_id: order.supplier_id || partnerRec?.id || null,
      title: `Thanh toán tiền mua xăng dầu theo ĐĐH ${order.order_no}`,
      beneficiary_info: order.supplier_name || DEFAULT_FRANCHISE_SUPPLIER,
      beneficiary_bank_account: partnerRec?.bank_account_no || partnerRec?.bank_account || '',
      beneficiary_bank_name: partnerRec?.bank_name || '',
      reason: `Thanh toán tiền mua xăng dầu nhận tại ${order.depot_name} theo Đơn đặt hàng số ${order.order_no} (ngày giao ${formatDateVN(order.delivery_date)})`,
      payment_method: 'BANK_TRANSFER',
      due_date: order.delivery_date || getTodayVN(),
      amount: total,
      payment_line_items: items.map((it) => ({
        label: `${it.item_name} (CK ${formatVND(it.discount_per_liter)} đ/lít)`,
        meta: `${formatVND(it.quantity_liters)} lít × ${formatVND(it.unit_price)} đ`,
        amount: Math.round(Number(it.line_total || 0)),
      })),
    });
  };

  const handleSubmitPaymentRequest = async (e) => {
    e.preventDefault();
    if (!dnttModal || isSaving) return;
    setIsSaving(true);
    try {
      const res = await createPaymentRequestLinkedRemote({
        companyId,
        stationId: dnttModal.station_id,
        partnerId: dnttModal.partner_id,
        title: dnttModal.title,
        beneficiaryInfo: dnttModal.beneficiary_info,
        beneficiaryBankAccount: dnttModal.beneficiary_bank_account,
        beneficiaryBankName: dnttModal.beneficiary_bank_name,
        reason: dnttModal.reason,
        amount: dnttModal.amount,
        dueDate: dnttModal.due_date,
        paymentMethod: dnttModal.payment_method,
        purchaseOrderId: dnttModal.purchase_order_id,
        purchaseOrderNo: dnttModal.purchase_order_no,
        paymentLineItems: dnttModal.payment_line_items,
        user: userProfile,
      });
      if (res.error || !res.data) {
        notify(`Không thể tạo Đề nghị thanh toán: ${res.error || 'Lỗi không xác định'}`, 'err');
        return;
      }
      setDnttModal(null);
      if (typeof refreshStationOperations === 'function') {
        await refreshStationOperations({ silent: true });
      }
      await loadData();
      notify(
        res.alreadyExists
          ? `Đơn đặt hàng này đã có Đề nghị thanh toán ${res.data.request_code} — mở lại bản in.`
          : `Đã tạo Đề nghị thanh toán ${res.data.request_code} và đồng bộ sang mục Đề nghị Chi.`
      );
      setPrintState({ docType: 'PAYMENT_REQUEST', record: res.data });
    } finally {
      setIsSaving(false);
    }
  };

  const stationNameById = (stId) => {
    const st = (stations || []).find((s) => String(s.id) === String(stId));
    return st ? `${st.station_code || ''} — ${st.station_name || st.name}` : 'Văn phòng / Kho trạm';
  };

  return (
    <div className="space-y-4">
      {banner && (
        <div
          className={`px-3.5 py-2.5 rounded-[var(--radius-md)] border text-xs font-medium flex items-center justify-between gap-2 ${
            banner.type === 'err'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="text-[11px] font-semibold underline cursor-pointer">
            Đóng
          </button>
        </div>
      )}

      {/* THANH TÓM TẮT CHIẾT KHẤU HIỆN HÀNH + ĐIỀU HƯỚNG 3 MỤC */}
      <div className="bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 bg-slate-100 p-1 rounded-[var(--radius-md)] text-xs font-semibold">
            {[
              { id: 'orders', label: `Đơn đặt hàng (${orders.length})`, icon: 'ph-file-text' },
              { id: 'requisitions', label: `Đề xuất mua hàng (${requisitions.length})`, icon: 'ph-clipboard-text' },
              { id: 'discounts', label: 'Bảng CK Petrolimex ngày', icon: 'ph-tag' },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`px-3 py-1.5 rounded transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                  subTab === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <i className={`ph ${t.icon} text-sm`} />
                <span>{t.label}</span>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canCreate && (
              <>
                <Button type="button" variant="secondary" size="sm" icon="ph-clipboard-text" onClick={openNewReqModal}>
                  Lập Đề xuất mua hàng
                </Button>
                <Button type="button" variant="primary" size="sm" icon="ph-plus" onClick={() => openNewOrderModal(null)}>
                  Lập Đơn đặt hàng (ĐĐH)
                </Button>
              </>
            )}
          </div>
        </div>

        {/* Dải thông tin CK đang áp dụng */}
        <div className="px-3 py-2 rounded bg-slate-50 border border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-700">
            <span className="font-semibold text-slate-900">
              Bảng CK áp dụng:{' '}
              {latestDiscount
                ? `${formatDateVN(latestDiscount.effective_date)} · ${latestDiscount.depot_name}`
                : 'Chưa nhập bảng CK hôm nay'}
            </span>
            {(latestDiscount?.items || [])
              .filter((it) => Number(it.discount_per_liter || 0) > 0)
              .map((it) => (
                <span key={it.item_code} className="font-mono text-[11px]">
                  <span className="text-slate-500">{it.item_code}:</span>{' '}
                  <b className="text-teal-800">CK {formatVND(it.discount_per_liter)}</b>{' '}
                  <span className="text-slate-500">({formatVND(it.net_unit_price)} đ/l)</span>
                </span>
              ))}
          </div>
          <button
            type="button"
            onClick={() => setSubTab('discounts')}
            className="text-[11px] font-semibold text-teal-700 hover:underline cursor-pointer"
          >
            Cập nhật CK hôm nay →
          </button>
        </div>
      </div>

      {/* =====================================================================
          SUBTAB 1: DANH SÁCH ĐƠN ĐẶT HÀNG (ĐĐH)
          ===================================================================== */}
      {subTab === 'orders' && (
        <DataTableShell
          title="Danh sách Đơn đặt hàng xăng dầu (Nhượng quyền Petrolimex Sài Gòn)"
          right={
            <Button type="button" variant="secondary" size="sm" icon="ph-arrows-clockwise" onClick={loadData} disabled={loading}>
              {loading ? 'Đang tải...' : 'Làm mới'}
            </Button>
          }
        >
          <div className="overflow-x-auto">
            <table className="erp-table w-full text-left border-collapse text-xs">
              <thead>
                <tr>
                  <th className="py-2.5 px-3">Số ĐĐH</th>
                  <th className="py-2.5 px-3">Ngày đặt / Nhận</th>
                  <th className="py-2.5 px-3">Nhà cung cấp &amp; Kho</th>
                  <th className="py-2.5 px-3">Mặt hàng &amp; Chiết khấu</th>
                  <th className="py-2.5 px-3 text-right">Tổng lít</th>
                  <th className="py-2.5 px-3 text-right">Thành tiền (VNĐ)</th>
                  <th className="py-2.5 px-3">Trạng thái</th>
                  <th className="py-2.5 px-3 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {orders.length === 0 ? (
                  <tr>
                    <td colSpan={8}>
                      <EmptyState
                        icon="ph-file-text"
                        title="Chưa có Đơn đặt hàng nào"
                        description="Bấm 'Lập Đơn đặt hàng (ĐĐH)' để tạo đơn theo đúng giá chiết khấu Petrolimex hôm nay và in mẫu A4 gửi đầu mối."
                      />
                    </td>
                  </tr>
                ) : (
                  orders.map((ord) => {
                    const meta = ORDER_STATUS_META[ord.status] || ORDER_STATUS_META.SENT;
                    return (
                      <tr key={ord.id}>
                        <td className="py-2.5 px-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                          {ord.order_no}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">
                          <div>Đặt: {formatDateVN(ord.order_date)}</div>
                          <div className="text-[11px] text-slate-400">Giao: {formatDateVN(ord.delivery_date)}</div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900">{ord.supplier_name}</div>
                          <div className="text-[11px] text-slate-500">{ord.depot_name}</div>
                        </td>
                        <td className="py-2.5 px-3 space-y-0.5">
                          {(Array.isArray(ord.items) ? ord.items : []).map((it, i) => (
                            <div key={i} className="text-[11px] text-slate-700">
                              <b>{it.item_name}</b>: {formatVND(it.quantity_liters)} L × {formatVND(it.unit_price)} đ
                              {Number(it.discount_per_liter || 0) > 0 && (
                                <span className="text-slate-500"> (CK {formatVND(it.discount_per_liter)})</span>
                              )}
                            </div>
                          ))}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold">
                          {formatVND(ord.total_liters)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-slate-900">
                          {formatVND(ord.total_amount)} ₫
                        </td>
                        <td className="py-2.5 px-3">
                          <select
                            value={ord.status}
                            onChange={async (e) => {
                              const nextSt = e.target.value;
                              const res = await updateFuelPurchaseOrderStatusRemote({
                                companyId,
                                orderId: ord.id,
                                status: nextSt,
                              });
                              if (!res.error) loadData();
                            }}
                            className="px-2 py-1 text-[11px] font-semibold border border-slate-200 rounded bg-white text-slate-800"
                          >
                            {Object.entries(ORDER_STATUS_META).map(([k, v]) => (
                              <option key={k} value={k}>
                                {v.label}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() => setPrintState({ docType: 'ORDER', record: ord })}
                            className="px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <i className="ph ph-printer" /> In ĐĐH
                          </button>
                          <button
                            type="button"
                            onClick={() => openPaymentRequestFromOrder(ord)}
                            className={`px-2.5 py-1 rounded font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer ${
                              ord.linked_request_id
                                ? 'border border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100'
                                : 'bg-[#0F294A] hover:bg-[#12355B] text-white'
                            }`}
                          >
                            <i className="ph ph-receipt" />
                            <span>{ord.linked_request_id ? 'Xem ĐNTT' : 'Tạo ĐNTT'}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </DataTableShell>
      )}

      {/* =====================================================================
          SUBTAB 2: ĐỀ XUẤT MUA HÀNG (ĐXMH)
          ===================================================================== */}
      {subTab === 'requisitions' && (
        <DataTableShell title="Danh sách Đề xuất mua hàng (Nội bộ -> Duyệt -> 1 chạm ra ĐĐH)">
          <div className="overflow-x-auto">
            <table className="erp-table w-full text-left border-collapse text-xs">
              <thead>
                <tr>
                  <th className="py-2.5 px-3">Số ĐXMH</th>
                  <th className="py-2.5 px-3">Ngày lập</th>
                  <th className="py-2.5 px-3">Cửa hàng / Người đề xuất</th>
                  <th className="py-2.5 px-3">Nội dung đề xuất</th>
                  <th className="py-2.5 px-3 text-right">Tổng tiền dự kiến</th>
                  <th className="py-2.5 px-3">Trạng thái</th>
                  <th className="py-2.5 px-3 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {requisitions.length === 0 ? (
                  <tr>
                    <td colSpan={7}>
                      <EmptyState
                        icon="ph-clipboard-text"
                        title="Chưa có Đề xuất mua hàng nào"
                        description="Nhân viên Kinh doanh hoặc Cửa hàng trưởng lập Đề xuất mua hàng để trình Giám đốc duyệt trước khi phát hành Đơn đặt hàng."
                      />
                    </td>
                  </tr>
                ) : (
                  requisitions.map((r) => {
                    const stMeta = REQ_STATUS_META[r.status] || REQ_STATUS_META.PENDING;
                    return (
                      <tr key={r.id}>
                        <td className="py-2.5 px-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                          {r.requisition_no}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">
                          {formatDateVN(r.requisition_date)}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900">{stationNameById(r.station_id)}</div>
                          <div className="text-[11px] text-slate-500">Người lập: {r.created_by_name || '—'}</div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="text-slate-800">{r.reason}</div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {(r.items || []).map((it) => `${it.item_name}: ${formatVND(it.quantity_liters)} L`).join(' • ')}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-slate-900">
                          {formatVND(r.total_amount)} ₫
                        </td>
                        <td className="py-2.5 px-3">
                          <Badge tone={stMeta.tone} variant="soft">
                            {stMeta.label}
                          </Badge>
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setPrintState({
                                docType: 'REQUISITION',
                                record: r,
                                stationName: stationNameById(r.station_id),
                              })
                            }
                            className="px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <i className="ph ph-printer" /> In ĐXMH
                          </button>
                          {canApprove && r.status === 'PENDING' && (
                            <button
                              type="button"
                              onClick={async () => {
                                const res = await updateFuelRequisitionStatusRemote({
                                  companyId,
                                  requisitionId: r.id,
                                  status: 'APPROVED',
                                  user: userProfile,
                                });
                                if (!res.error) {
                                  notify(`Đã duyệt Đề xuất mua hàng ${r.requisition_no}.`);
                                  loadData();
                                }
                              }}
                              className="px-2.5 py-1 rounded bg-teal-700 hover:bg-teal-800 text-white font-semibold text-[11px] cursor-pointer"
                            >
                              Duyệt
                            </button>
                          )}
                          {(r.status === 'APPROVED' || r.status === 'PENDING') && (
                            <button
                              type="button"
                              onClick={() => openNewOrderModal(r)}
                              className="px-2.5 py-1 rounded bg-[#0F294A] hover:bg-[#12355B] text-white font-semibold text-[11px] cursor-pointer"
                            >
                              Tạo ĐĐH →
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </DataTableShell>
      )}

      {/* =====================================================================
          SUBTAB 3: BẢNG CHIẾT KHẤU PETROLIMEX NGÀY (NHẬP TAY + AI DÁN ẢNH/ZALO)
          ===================================================================== */}
      {subTab === 'discounts' && (
        <div className="bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Bảng Chiết Khấu Đầu Mối ({defaultSupplier.name})
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Nhập nhanh mức CK hoặc dán trực tiếp ảnh chụp bảng giá (<span className="font-mono font-semibold">Ctrl+V</span>) / tin Zalo để AI tự điền — Đơn đặt hàng sẽ tự tính <span className="font-mono">Đơn giá = Giá bán lẻ − CK</span>.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={discFileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) parseDiscountWithAi({ file: f });
                }}
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={isParsingDisc ? 'ph-spinner' : 'ph-camera'}
                disabled={isParsingDisc}
                onClick={() => discFileInputRef.current?.click()}
              >
                {isParsingDisc ? 'AI đang đọc...' : 'Tải ảnh bảng CK'}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon="ph-clipboard-text"
                onClick={() => setShowDiscZalo((v) => !v)}
              >
                Dán tin Zalo CK
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                icon="ph-floppy-disk"
                disabled={isSaving}
                onClick={handleSaveDiscountSchedule}
              >
                {isSaving ? 'Đang lưu...' : 'Lưu bảng CK'}
              </Button>
            </div>
          </div>

          {showDiscZalo && (
            <div className="p-3 bg-slate-50 rounded border border-slate-200 space-y-2 text-xs">
              <div className="font-semibold text-slate-700">Dán nội dung tin nhắn báo chiết khấu Zalo từ Petrolimex Sài Gòn:</div>
              <textarea
                rows={3}
                value={discZaloText}
                onChange={(e) => setDiscZaloText(e.target.value)}
                placeholder="VD: Ngày 11/12 Kho Nhà Bè: DO 0,05S-II CK 570, Xăng E10 RON95 Mức 3 CK 470, RON 95-III CK 500..."
                className="w-full p-2 border border-slate-300 rounded bg-white text-xs"
              />
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={isParsingDisc || !discZaloText.trim()}
                onClick={() => parseDiscountWithAi({ rawText: discZaloText })}
              >
                {isParsingDisc ? 'Đang phân tích...' : 'AI bóc tách tin Zalo'}
              </Button>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Ngày hiệu lực CK</label>
              <input
                type="date"
                value={discDate}
                onChange={(e) => setDiscDate(e.target.value)}
                className="erp-input w-full"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Kho xuất hàng</label>
              <input
                type="text"
                list="depot-suggestions"
                value={discDepot}
                onChange={(e) => setDiscDepot(e.target.value)}
                className="erp-input w-full"
              />
              <datalist id="depot-suggestions">
                {DEFAULT_DEPOT_OPTIONS.map((d) => (
                  <option key={d} value={d} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Vùng giá bán lẻ gốc</label>
              <select
                value={discZone}
                onChange={(e) => setDiscZone(Number(e.target.value))}
                className="erp-input w-full"
              >
                <option value={1}>Vùng 1 (TP. Hồ Chí Minh)</option>
                <option value={2}>Vùng 2 (+2%)</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Ghi chú bảng CK</label>
              <input
                type="text"
                value={discNote}
                onChange={(e) => setDiscNote(e.target.value)}
                placeholder="VD: Áp dụng từ 08h00..."
                className="erp-input w-full"
              />
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-[var(--radius-md)]">
            <table className="erp-table w-full text-xs text-left border-collapse">
              <thead>
                <tr>
                  <th className="py-2 px-3">Mặt hàng (Danh mục VTHH)</th>
                  <th className="py-2 px-3 text-right w-40">Giá bán lẻ (VNĐ/lít)</th>
                  <th className="py-2 px-3 text-right w-40">Chiết khấu CK (đ/lít)</th>
                  <th className="py-2 px-3 text-right w-44">Đơn giá đặt hàng (VNĐ/lít)</th>
                </tr>
              </thead>
              <tbody>
                {discRows.map((row, idx) => (
                  <tr key={row.item_code}>
                    <td className="py-2 px-3">
                      <div className="font-semibold text-slate-900">{row.item_name}</div>
                      <div className="text-[10px] font-mono text-slate-400">{row.item_code}</div>
                    </td>
                    <td className="py-2 px-3">
                      <input
                        type="number"
                        value={row.retail_price || ''}
                        onChange={(e) => {
                          const retail = Math.max(0, Number(e.target.value || 0));
                          setDiscRows((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? { ...r, retail_price: retail, net_unit_price: Math.max(0, retail - Number(r.discount_per_liter || 0)) }
                                : r
                            )
                          );
                        }}
                        className="erp-input erp-mono w-full text-right tabular-nums"
                      />
                    </td>
                    <td className="py-2 px-3">
                      <input
                        type="number"
                        value={row.discount_per_liter || ''}
                        placeholder="0"
                        onChange={(e) => {
                          const ck = Math.max(0, Number(e.target.value || 0));
                          setDiscRows((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? { ...r, discount_per_liter: ck, net_unit_price: Math.max(0, Number(r.retail_price || 0) - ck) }
                                : r
                            )
                          );
                        }}
                        className="erp-input erp-mono w-full text-right font-bold text-teal-800 tabular-nums"
                      />
                    </td>
                    <td className="py-2 px-3 text-right font-mono font-bold text-slate-900 tabular-nums">
                      {formatVND(row.net_unit_price)} ₫
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* =====================================================================
          MODAL 1: LẬP ĐƠN ĐẶT HÀNG (ĐĐH)
          ===================================================================== */}
      {orderModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSubmitOrder}
            className="bg-white rounded-[var(--radius-lg)] border border-slate-200 w-full max-w-4xl max-h-[92vh] overflow-y-auto p-5 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Lập Đơn Đặt Hàng Xăng Dầu (ĐĐH)</h3>
                <p className="text-[11px] text-slate-500">
                  Tự động áp dụng giá bán lẻ hiện hành trừ chiết khấu hôm nay — In chuẩn mẫu công ty Hà Sơn Petro
                </p>
              </div>
              <button type="button" onClick={() => setOrderModal(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <i className="ph ph-x text-lg" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Số Đơn đặt hàng *</label>
                <input
                  type="text"
                  required
                  value={orderModal.order_no}
                  onChange={(e) => setOrderModal({ ...orderModal, order_no: e.target.value })}
                  className="erp-input erp-mono font-bold w-full"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Ngày lập đơn *</label>
                <input
                  type="date"
                  required
                  value={orderModal.order_date}
                  onChange={(e) =>
                    setOrderModal({
                      ...orderModal,
                      order_date: e.target.value,
                      order_no: generateNextOrderNo(e.target.value, orders),
                    })
                  }
                  className="erp-input w-full"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Thời gian nhận hàng *</label>
                <input
                  type="date"
                  required
                  value={orderModal.delivery_date}
                  onChange={(e) => setOrderModal({ ...orderModal, delivery_date: e.target.value })}
                  className="erp-input w-full"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">Kính gửi (Nhà cung cấp) *</label>
                <input
                  type="text"
                  required
                  value={orderModal.supplier_name}
                  onChange={(e) => setOrderModal({ ...orderModal, supplier_name: e.target.value })}
                  className="erp-input font-semibold w-full"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">1. Kho nhận *</label>
                <input
                  type="text"
                  required
                  list="depot-suggestions-modal"
                  value={orderModal.depot_name}
                  onChange={(e) => setOrderModal({ ...orderModal, depot_name: e.target.value })}
                  className="erp-input w-full"
                />
                <datalist id="depot-suggestions-modal">
                  {DEFAULT_DEPOT_OPTIONS.map((d) => (
                    <option key={d} value={d} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">2. Phương tiện nhận hàng</label>
                <input
                  type="text"
                  value={orderModal.vehicle_info}
                  onChange={(e) => setOrderModal({ ...orderModal, vehicle_info: e.target.value })}
                  className="erp-input w-full"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">3. Người nhận hàng</label>
                <input
                  type="text"
                  value={orderModal.receiver_info}
                  onChange={(e) => setOrderModal({ ...orderModal, receiver_info: e.target.value })}
                  className="erp-input w-full"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">5. Thời gian thanh toán</label>
                <input
                  type="text"
                  value={orderModal.payment_terms}
                  onChange={(e) => setOrderModal({ ...orderModal, payment_terms: e.target.value })}
                  className="erp-input w-full"
                />
              </div>
            </div>

            {/* Bảng dòng hàng */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-800">6. Chi tiết số lượng &amp; đơn giá chiết khấu</span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon="ph-plus"
                  onClick={() =>
                    setOrderModal((prev) => ({
                      ...prev,
                      items: [...prev.items, buildDefaultLineRow()],
                    }))
                  }
                >
                  Thêm mặt hàng
                </Button>
              </div>
              <div className="overflow-x-auto border border-slate-200 rounded">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="p-2">Mặt hàng (VTHH)</th>
                      <th className="p-2 w-28 text-right">SL (Lít)</th>
                      <th className="p-2 w-28 text-right">Giá BL</th>
                      <th className="p-2 w-24 text-right">CK (đ/l)</th>
                      <th className="p-2 w-28 text-right">Đơn giá</th>
                      <th className="p-2 w-36 text-right">Thành tiền</th>
                      <th className="p-2 w-10" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {orderModal.items.map((it, idx) => (
                      <tr key={idx}>
                        <td className="p-1.5">
                          <select
                            value={it.item_code}
                            onChange={(e) => updateModalLineItem(setOrderModal, idx, { item_code: e.target.value })}
                            className="erp-input w-full font-semibold"
                          >
                            {fuelCatalog.map((c) => (
                              <option key={c.item_code} value={c.item_code}>
                                {c.item_name}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="p-1.5">
                          <input
                            type="number"
                            min={1}
                            required
                            value={it.quantity_liters || ''}
                            onChange={(e) =>
                              updateModalLineItem(setOrderModal, idx, { quantity_liters: Number(e.target.value || 0) })
                            }
                            className="erp-input erp-mono w-full text-right font-bold"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="number"
                            value={it.retail_price || ''}
                            onChange={(e) =>
                              updateModalLineItem(setOrderModal, idx, { retail_price: Number(e.target.value || 0) })
                            }
                            className="erp-input erp-mono w-full text-right"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="number"
                            value={it.discount_per_liter || ''}
                            onChange={(e) =>
                              updateModalLineItem(setOrderModal, idx, { discount_per_liter: Number(e.target.value || 0) })
                            }
                            className="erp-input erp-mono w-full text-right text-teal-800 font-semibold"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="number"
                            required
                            value={it.unit_price || ''}
                            onChange={(e) =>
                              updateModalLineItem(setOrderModal, idx, { unit_price: Number(e.target.value || 0) })
                            }
                            className="erp-input erp-mono w-full text-right font-bold"
                          />
                        </td>
                        <td className="p-2 text-right font-mono font-bold text-slate-900 tabular-nums">
                          {formatVND(it.line_total)}
                        </td>
                        <td className="p-1.5 text-center">
                          <button
                            type="button"
                            disabled={orderModal.items.length <= 1}
                            onClick={() =>
                              setOrderModal((prev) => ({
                                ...prev,
                                items: prev.items.filter((_, i) => i !== idx),
                              }))
                            }
                            className="text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                          >
                            <i className="ph ph-trash" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {(() => {
                const totAmt = orderModal.items.reduce((s, it) => s + Number(it.line_total || 0), 0);
                const totL = orderModal.items.reduce((s, it) => s + Number(it.quantity_liters || 0), 0);
                return (
                  <div className="p-3 bg-slate-50 rounded border border-slate-200 flex flex-wrap items-center justify-between gap-2">
                    <div className="italic text-slate-600">
                      Bằng chữ: <b>{totAmt > 0 ? numberToVietnameseWords(totAmt, 'đồng chẵn.') : 'Không đồng.'}</b>
                    </div>
                    <div className="font-mono font-bold text-slate-900">
                      Tổng: {formatVND(totL)} lít — {formatVND(totAmt)} ₫
                    </div>
                  </div>
                );
              })()}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <Button type="button" variant="secondary" size="md" onClick={() => setOrderModal(null)}>
                Hủy
              </Button>
              <Button type="submit" variant="primary" size="md" icon="ph-check" disabled={isSaving}>
                {isSaving ? 'Đang lưu...' : 'Lưu & Mở bản in ĐĐH'}
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* =====================================================================
          MODAL 2: LẬP ĐỀ XUẤT MUA HÀNG (ĐXMH)
          ===================================================================== */}
      {reqModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSubmitRequisition}
            className="bg-white rounded-[var(--radius-lg)] border border-slate-200 w-full max-w-3xl max-h-[90vh] overflow-y-auto p-5 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">Lập Giấy Đề Xuất Mua Hàng (ĐXMH)</h3>
              <button type="button" onClick={() => setReqModal(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <i className="ph ph-x text-lg" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Số Đề xuất *</label>
                <input
                  type="text"
                  required
                  value={reqModal.requisition_no}
                  onChange={(e) => setReqModal({ ...reqModal, requisition_no: e.target.value })}
                  className="erp-input erp-mono font-bold w-full"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Cửa hàng nhận</label>
                <select
                  value={reqModal.station_id}
                  onChange={(e) => setReqModal({ ...reqModal, station_id: e.target.value })}
                  className="erp-input w-full"
                >
                  <option value="">Toàn hệ thống / Văn phòng</option>
                  {(stations || []).map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.station_code} — {st.station_name || st.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Ngày dự kiến giao</label>
                <input
                  type="date"
                  value={reqModal.expected_delivery_date}
                  onChange={(e) => setReqModal({ ...reqModal, expected_delivery_date: e.target.value })}
                  className="erp-input w-full"
                />
              </div>
              <div className="sm:col-span-3">
                <label className="block font-semibold text-slate-700 mb-1">Lý do / Căn cứ đề xuất</label>
                <input
                  type="text"
                  value={reqModal.reason}
                  onChange={(e) => setReqModal({ ...reqModal, reason: e.target.value })}
                  className="erp-input w-full"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-800">Chi tiết mặt hàng đề xuất nhập</span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon="ph-plus"
                  onClick={() =>
                    setReqModal((prev) => ({ ...prev, items: [...prev.items, buildDefaultLineRow()] }))
                  }
                >
                  Thêm mặt hàng
                </Button>
              </div>
              <div className="overflow-x-auto border border-slate-200 rounded">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="p-2">Mặt hàng</th>
                      <th className="p-2 w-28 text-right">SL (Lít)</th>
                      <th className="p-2 w-24 text-right">CK (đ/l)</th>
                      <th className="p-2 w-28 text-right">Đơn giá mua</th>
                      <th className="p-2 w-36 text-right">Thành tiền</th>
                      <th className="p-2 w-10" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {reqModal.items.map((it, idx) => (
                      <tr key={idx}>
                        <td className="p-1.5">
                          <select
                            value={it.item_code}
                            onChange={(e) => updateModalLineItem(setReqModal, idx, { item_code: e.target.value })}
                            className="erp-input w-full font-semibold"
                          >
                            {fuelCatalog.map((c) => (
                              <option key={c.item_code} value={c.item_code}>
                                {c.item_name}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="p-1.5">
                          <input
                            type="number"
                            min={1}
                            required
                            value={it.quantity_liters || ''}
                            onChange={(e) =>
                              updateModalLineItem(setReqModal, idx, { quantity_liters: Number(e.target.value || 0) })
                            }
                            className="erp-input erp-mono w-full text-right font-bold"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="number"
                            value={it.discount_per_liter || ''}
                            onChange={(e) =>
                              updateModalLineItem(setReqModal, idx, { discount_per_liter: Number(e.target.value || 0) })
                            }
                            className="erp-input erp-mono w-full text-right"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            type="number"
                            required
                            value={it.unit_price || ''}
                            onChange={(e) =>
                              updateModalLineItem(setReqModal, idx, { unit_price: Number(e.target.value || 0) })
                            }
                            className="erp-input erp-mono w-full text-right font-bold"
                          />
                        </td>
                        <td className="p-2 text-right font-mono font-bold text-slate-900">
                          {formatVND(it.line_total)}
                        </td>
                        <td className="p-1.5 text-center">
                          <button
                            type="button"
                            disabled={reqModal.items.length <= 1}
                            onClick={() =>
                              setReqModal((prev) => ({
                                ...prev,
                                items: prev.items.filter((_, i) => i !== idx),
                              }))
                            }
                            className="text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                          >
                            <i className="ph ph-trash" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <Button type="button" variant="secondary" size="md" onClick={() => setReqModal(null)}>
                Hủy
              </Button>
              <Button type="submit" variant="primary" size="md" disabled={isSaving}>
                {isSaving ? 'Đang gửi...' : 'Gửi Đề xuất mua hàng'}
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* =====================================================================
          MODAL 3: 1 CHẠM TẠO ĐỀ NGHỊ THANH TOÁN (ĐNTT) TỪ ĐĐH
          ===================================================================== */}
      {dnttModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSubmitPaymentRequest}
            className="bg-white rounded-[var(--radius-lg)] border border-slate-200 w-full max-w-2xl p-5 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Tạo Giấy Đề Nghị Thanh Toán (ĐNTT)</h3>
                <p className="text-[11px] text-slate-500">
                  Liên thông từ Đơn đặt hàng <span className="font-mono font-semibold">{dnttModal.purchase_order_no}</span> → Tự đồng bộ sang mục Đề nghị Chi để Kế toán lập UNC
                </p>
              </div>
              <button type="button" onClick={() => setDnttModal(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <i className="ph ph-x text-lg" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">Đơn vị thụ hưởng *</label>
                <input
                  type="text"
                  required
                  value={dnttModal.beneficiary_info}
                  onChange={(e) => setDnttModal({ ...dnttModal, beneficiary_info: e.target.value })}
                  className="erp-input font-semibold w-full"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Số tài khoản thụ hưởng</label>
                <input
                  type="text"
                  value={dnttModal.beneficiary_bank_account}
                  onChange={(e) => setDnttModal({ ...dnttModal, beneficiary_bank_account: e.target.value })}
                  placeholder="Nhập STK Petrolimex Sài Gòn..."
                  className="erp-input erp-mono w-full"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Tại Ngân hàng</label>
                <input
                  type="text"
                  value={dnttModal.beneficiary_bank_name}
                  onChange={(e) => setDnttModal({ ...dnttModal, beneficiary_bank_name: e.target.value })}
                  placeholder="VD: Vietcombank CN TP.HCM"
                  className="erp-input w-full"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Hình thức thanh toán</label>
                <select
                  value={dnttModal.payment_method}
                  onChange={(e) => setDnttModal({ ...dnttModal, payment_method: e.target.value })}
                  className="erp-input w-full"
                >
                  <option value="BANK_TRANSFER">Chuyển khoản ngân hàng (UNC)</option>
                  <option value="CASH">Tiền mặt (Phiếu chi)</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Hạn thanh toán</label>
                <input
                  type="date"
                  value={dnttModal.due_date}
                  onChange={(e) => setDnttModal({ ...dnttModal, due_date: e.target.value })}
                  className="erp-input w-full"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">Nội dung đề nghị thanh toán *</label>
                <textarea
                  rows={2}
                  required
                  value={dnttModal.reason}
                  onChange={(e) => setDnttModal({ ...dnttModal, reason: e.target.value })}
                  className="erp-input w-full"
                />
              </div>
            </div>

            <div className="p-3 bg-slate-50 rounded border border-slate-200 flex items-center justify-between">
              <span className="text-slate-600 font-semibold">Tổng số tiền đề nghị thanh toán:</span>
              <span className="text-base font-mono font-bold text-slate-900">{formatVND(dnttModal.amount)} ₫</span>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200">
              {typeof onOpenRequestsTab === 'function' ? (
                <button
                  type="button"
                  onClick={() => {
                    setDnttModal(null);
                    onOpenRequestsTab();
                  }}
                  className="text-xs font-semibold text-teal-700 hover:underline cursor-pointer"
                >
                  Mở mục Đề nghị Chi →
                </button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <Button type="button" variant="secondary" size="md" onClick={() => setDnttModal(null)}>
                  Hủy
                </Button>
                <Button type="submit" variant="primary" size="md" icon="ph-printer" disabled={isSaving}>
                  {isSaving ? 'Đang tạo...' : 'Lưu & In Đề nghị thanh toán'}
                </Button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* MODAL IN A4 CHUNG CHO CẢ 3 MẪU (ĐĐH / ĐXMH / ĐNTT) */}
      {printState && (
        <ProcurementPrintModal
          docType={printState.docType}
          record={printState.record}
          companyLegal={systemConfig?.companyLegal}
          stationName={printState.stationName || ''}
          onClose={() => setPrintState(null)}
        />
      )}
    </div>
  );
}
