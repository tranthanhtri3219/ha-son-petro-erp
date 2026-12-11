/**
 * fuelProcurementService.js — Tầng dịch vụ Supabase cho phân hệ Đặt hàng Xăng dầu Nhượng quyền
 * Gồm:
 *  - Bảng Chiết khấu Đầu mối hàng ngày (public.supplier_discount_schedules)
 *  - Đề xuất mua hàng (public.fuel_purchase_requisitions)
 *  - Đơn đặt hàng (public.fuel_purchase_orders — Số: 01-11.12/2026/ĐĐH)
 *  - Liên thông 1 chạm sang Đề nghị thanh toán (public.requests) từ ĐĐH hoặc 1/nhiều Hóa đơn 331
 *  - Private Storage cho Con dấu & Chữ ký Giám đốc trên bucket 'erp-attachments' (Signed URL 300s)
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { getTodayVN } from '../utils/vnDate.js';
import { createSignedAttachmentUrl, PRIVATE_STORAGE_BUCKET } from './serviceUtils.js';

export const DEFAULT_FRANCHISE_SUPPLIER = 'CÔNG TY TNHH MTV PETROLIMEX SÀI GÒN';
export const DEFAULT_DEPOT_OPTIONS = [
  'Kho Petrolimex NB',
  'Tổng kho Xăng dầu Nhà Bè',
  'Kho Xăng dầu Cát Lái',
  'Kho Xăng dầu Vũng Tàu',
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const toUuidOrNull = (v) => (UUID_RE.test(String(v || '').trim()) ? String(v).trim() : null);

function makeClientUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const arr = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(arr);
  }
  arr[6] = (arr[6] & 0x0f) | 0x40;
  arr[8] = (arr[8] & 0x3f) | 0x80;
  const h = Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Sinh số Đơn đặt hàng chuẩn công ty Hà Sơn Petro:
 * Format: 01-11.12/2026/ĐĐH (tăng tuần tự 01, 02, 03... theo ngày đặt)
 */
export function generateNextOrderNo(orderDate = getTodayVN(), existingOrders = []) {
  const cleanDate = String(orderDate || getTodayVN()).slice(0, 10);
  const [yyyy, mm, dd] = cleanDate.split('-');
  const suffix = `-${dd || '01'}.${mm || '01'}/${yyyy || '2026'}/ĐĐH`;

  let maxSeq = 0;
  (Array.isArray(existingOrders) ? existingOrders : []).forEach((ord) => {
    const no = String(ord?.order_no || '').trim();
    if (!no.endsWith(suffix)) return;
    const m = no.match(/^(\d{1,3})-/);
    if (m) {
      const seq = Number(m[1]);
      if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    }
  });

  return `${String(maxSeq + 1).padStart(2, '0')}${suffix}`;
}

/**
 * Sinh số Đề xuất mua hàng: ĐXMH-YYMM-0001
 */
export function generateNextRequisitionNo(reqDate = getTodayVN(), existingReqs = []) {
  const cleanDate = String(reqDate || getTodayVN()).slice(0, 10);
  const [yyyy, mm] = cleanDate.split('-');
  const prefix = `ĐXMH-${String(yyyy || '2026').slice(-2)}${mm || '01'}-`;

  let maxSeq = 0;
  (Array.isArray(existingReqs) ? existingReqs : []).forEach((r) => {
    const no = String(r?.requisition_no || '').trim();
    if (!no.startsWith(prefix)) return;
    const tail = Number(no.slice(prefix.length));
    if (Number.isFinite(tail) && tail > maxSeq) maxSeq = tail;
  });

  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}

/**
 * Chuẩn hóa danh sách dòng hàng đặt mua (tính đơn giá = Giá bán lẻ - CK và thành tiền)
 */
export function normalizeProcurementItems(rawItems = []) {
  return (Array.isArray(rawItems) ? rawItems : [])
    .map((it) => {
      const qty = Math.max(0, Math.round(Number(it?.quantity_liters ?? it?.quantity ?? 0)));
      const retail = Math.max(0, Math.round(Number(it?.retail_price ?? 0)));
      const discount = Math.max(0, Math.round(Number(it?.discount_per_liter ?? it?.discount ?? 0)));
      const explicitUnit = Math.round(Number(it?.unit_price ?? 0));
      const unitPrice = explicitUnit > 0 ? explicitUnit : retail > 0 ? Math.max(0, retail - discount) : 0;
      const lineTotal = Math.round(qty * unitPrice);
      return {
        item_code: String(it?.item_code || '').trim().toUpperCase(),
        item_name: String(it?.item_name || it?.item_code || '').trim(),
        unit: String(it?.unit || 'Lít').trim(),
        quantity_liters: qty,
        retail_price: retail,
        discount_per_liter: discount,
        unit_price: unitPrice,
        line_total: lineTotal,
      };
    })
    .filter((it) => it.item_code && it.quantity_liters > 0);
}

// =============================================================================
// 1. FETCH BUNDLE (Chiết khấu + Đề xuất mua hàng + Đơn đặt hàng)
// =============================================================================

export async function fetchFuelProcurementBundle({ companyId = null } = {}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return { discounts: [], requisitions: [], orders: [], error: null, mode: 'local' };
  }

  try {
    const [discRes, reqRes, ordRes] = await Promise.all([
      supabase
        .from('supplier_discount_schedules')
        .select('*')
        .eq('company_id', companyId)
        .order('effective_date', { ascending: false })
        .order('updated_at', { ascending: false })
        .limit(60),
      supabase
        .from('fuel_purchase_requisitions')
        .select('*')
        .eq('company_id', companyId)
        .order('requisition_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(100),
      supabase
        .from('fuel_purchase_orders')
        .select('*')
        .eq('company_id', companyId)
        .order('order_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(150),
    ]);

    const errMsg = discRes.error?.message || reqRes.error?.message || ordRes.error?.message || null;
    return {
      discounts: Array.isArray(discRes.data) ? discRes.data : [],
      requisitions: Array.isArray(reqRes.data) ? reqRes.data : [],
      orders: Array.isArray(ordRes.data) ? ordRes.data : [],
      error: errMsg,
      mode: 'supabase',
    };
  } catch (err) {
    return {
      discounts: [],
      requisitions: [],
      orders: [],
      error: err?.message || 'Lỗi tải dữ liệu đặt hàng xăng dầu.',
      mode: 'supabase',
    };
  }
}

// =============================================================================
// 2. BẢNG CHIẾT KHẤU NGÀY (UPSERT)
// =============================================================================

export async function upsertDiscountScheduleRemote({
  companyId,
  supplierId = null,
  supplierName = DEFAULT_FRANCHISE_SUPPLIER,
  depotName = 'Kho Petrolimex NB',
  effectiveDate = getTodayVN(),
  priceZone = 1,
  items = [],
  sourceMethod = 'MANUAL',
  note = '',
  user = null,
}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return {
      data: {
        id: makeClientUuid(),
        company_id: companyId,
        supplier_id: toUuidOrNull(supplierId),
        supplier_name: supplierName,
        depot_name: depotName,
        effective_date: effectiveDate,
        price_zone: Number(priceZone) === 2 ? 2 : 1,
        items,
        source_method: sourceMethod,
        note,
        created_by_name: user?.full_name || 'Kinh doanh',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      error: null,
    };
  }

  const payload = {
    company_id: companyId,
    supplier_id: toUuidOrNull(supplierId),
    supplier_name: String(supplierName || DEFAULT_FRANCHISE_SUPPLIER).trim(),
    depot_name: String(depotName || 'Kho Petrolimex NB').trim(),
    effective_date: String(effectiveDate || getTodayVN()).slice(0, 10),
    price_zone: Number(priceZone) === 2 ? 2 : 1,
    items: Array.isArray(items) ? items : [],
    source_method: sourceMethod || 'MANUAL',
    note: String(note || '').trim() || null,
    created_by: toUuidOrNull(user?.id),
    created_by_name: user?.full_name || user?.email || 'Kinh doanh',
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from('supplier_discount_schedules')
    .upsert(payload, { onConflict: 'company_id,supplier_name,depot_name,effective_date' })
    .select('*')
    .single();

  return { data: data || null, error: error?.message || null };
}

// =============================================================================
// 3. ĐỀ XUẤT MUA HÀNG (ĐXMH)
// =============================================================================

export async function createFuelRequisitionRemote({
  companyId,
  stationId = null,
  requisitionNo,
  requisitionDate = getTodayVN(),
  supplierId = null,
  supplierName = DEFAULT_FRANCHISE_SUPPLIER,
  depotName = 'Kho Petrolimex NB',
  expectedDeliveryDate = getTodayVN(),
  discountScheduleId = null,
  items = [],
  reason = '',
  user = null,
}) {
  const cleanItems = normalizeProcurementItems(items);
  if (cleanItems.length === 0) {
    return { data: null, error: 'Vui lòng nhập ít nhất 1 mặt hàng có số lượng > 0 lít.' };
  }
  const totalLiters = cleanItems.reduce((s, it) => s + it.quantity_liters, 0);
  const totalAmount = cleanItems.reduce((s, it) => s + it.line_total, 0);

  const row = {
    company_id: companyId,
    station_id: toUuidOrNull(stationId),
    requisition_no: String(requisitionNo || '').trim(),
    requisition_date: String(requisitionDate || getTodayVN()).slice(0, 10),
    supplier_id: toUuidOrNull(supplierId),
    supplier_name: String(supplierName || DEFAULT_FRANCHISE_SUPPLIER).trim(),
    depot_name: String(depotName || 'Kho Petrolimex NB').trim(),
    expected_delivery_date: String(expectedDeliveryDate || requisitionDate || getTodayVN()).slice(0, 10),
    discount_schedule_id: toUuidOrNull(discountScheduleId),
    items: cleanItems,
    total_liters: totalLiters,
    total_amount: totalAmount,
    reason: String(reason || '').trim() || 'Nhập bổ sung tồn bồn phục vụ bán hàng tại trạm',
    status: 'PENDING',
    created_by: toUuidOrNull(user?.id),
    created_by_name: user?.full_name || user?.email || 'Kinh doanh',
    idempotency_key: `fuel-req:${makeClientUuid()}`,
  };

  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { id: makeClientUuid(), ...row, created_at: new Date().toISOString() }, error: null };
  }

  const { data, error } = await supabase
    .from('fuel_purchase_requisitions')
    .insert(row)
    .select('*')
    .single();

  return { data: data || null, error: error?.message || null };
}

export async function updateFuelRequisitionStatusRemote({
  companyId,
  requisitionId,
  status,
  rejectionReason = '',
  user = null,
}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return {
      data: {
        id: requisitionId,
        status,
        rejection_reason: rejectionReason || null,
        approved_by_name: status === 'APPROVED' ? user?.full_name || 'Giám đốc' : null,
        approved_at: status === 'APPROVED' ? new Date().toISOString() : null,
      },
      error: null,
    };
  }

  const patch = {
    status,
    updated_at: new Date().toISOString(),
  };
  if (status === 'APPROVED') {
    patch.approved_by = toUuidOrNull(user?.id);
    patch.approved_by_name = user?.full_name || user?.email || 'Giám đốc';
    patch.approved_at = new Date().toISOString();
    patch.rejection_reason = null;
  } else if (status === 'REJECTED') {
    patch.rejection_reason = String(rejectionReason || '').trim() || 'Từ chối phê duyệt';
  }

  const { data, error } = await supabase
    .from('fuel_purchase_requisitions')
    .update(patch)
    .eq('id', requisitionId)
    .eq('company_id', companyId)
    .select('*')
    .single();

  return { data: data || null, error: error?.message || null };
}

// =============================================================================
// 4. ĐƠN ĐẶT HÀNG (ĐĐH — Số: 01-11.12/2026/ĐĐH)
// =============================================================================

export async function createFuelPurchaseOrderRemote({
  companyId,
  stationId = null,
  requisitionId = null,
  discountScheduleId = null,
  orderNo,
  orderDate = getTodayVN(),
  supplierId = null,
  supplierName = DEFAULT_FRANCHISE_SUPPLIER,
  depotName = 'Kho Petrolimex NB',
  vehicleInfo = 'Thông báo khi nhận hàng',
  receiverInfo = 'Thông báo khi nhận hàng',
  deliveryDate = getTodayVN(),
  paymentTerms = 'Theo thỏa thuận giữa hai bên',
  items = [],
  note = '',
  status = 'SENT',
  user = null,
}) {
  const cleanItems = normalizeProcurementItems(items);
  if (cleanItems.length === 0) {
    return { data: null, error: 'Đơn đặt hàng phải có ít nhất 1 mặt hàng có số lượng > 0 lít.' };
  }
  const totalLiters = cleanItems.reduce((s, it) => s + it.quantity_liters, 0);
  const totalAmount = cleanItems.reduce((s, it) => s + it.line_total, 0);

  const row = {
    company_id: companyId,
    station_id: toUuidOrNull(stationId),
    requisition_id: toUuidOrNull(requisitionId),
    discount_schedule_id: toUuidOrNull(discountScheduleId),
    order_no: String(orderNo || '').trim(),
    order_date: String(orderDate || getTodayVN()).slice(0, 10),
    supplier_id: toUuidOrNull(supplierId),
    supplier_name: String(supplierName || DEFAULT_FRANCHISE_SUPPLIER).trim(),
    depot_name: String(depotName || 'Kho Petrolimex NB').trim(),
    vehicle_info: String(vehicleInfo || 'Thông báo khi nhận hàng').trim(),
    receiver_info: String(receiverInfo || 'Thông báo khi nhận hàng').trim(),
    delivery_date: String(deliveryDate || orderDate || getTodayVN()).slice(0, 10),
    payment_terms: String(paymentTerms || 'Theo thỏa thuận giữa hai bên').trim(),
    items: cleanItems,
    total_liters: totalLiters,
    total_amount: totalAmount,
    note: String(note || '').trim() || null,
    status: status || 'SENT',
    created_by: toUuidOrNull(user?.id),
    created_by_name: user?.full_name || user?.email || 'Kinh doanh',
    idempotency_key: `fuel-po:${makeClientUuid()}`,
  };

  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { id: makeClientUuid(), ...row, created_at: new Date().toISOString() }, error: null };
  }

  const { data, error } = await supabase
    .from('fuel_purchase_orders')
    .insert(row)
    .select('*')
    .single();

  if (!error && data && toUuidOrNull(requisitionId)) {
    await supabase
      .from('fuel_purchase_requisitions')
      .update({ status: 'CONVERTED', updated_at: new Date().toISOString() })
      .eq('id', requisitionId)
      .eq('company_id', companyId);
  }

  return { data: data || null, error: error?.message || null };
}

export async function updateFuelPurchaseOrderStatusRemote({ companyId, orderId, status, patchExtra = {} }) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { id: orderId, status, ...patchExtra }, error: null };
  }

  const { data, error } = await supabase
    .from('fuel_purchase_orders')
    .update({ status, ...patchExtra, updated_at: new Date().toISOString() })
    .eq('id', orderId)
    .eq('company_id', companyId)
    .select('*')
    .single();

  return { data: data || null, error: error?.message || null };
}

// =============================================================================
// 5. LIÊN THÔNG 1 CHẠM: TẠO ĐỀ NGHỊ THANH TOÁN (ĐNTT) TỪ ĐĐH HOẶC HÓA ĐƠN 331
// =============================================================================

export async function createPaymentRequestLinkedRemote({
  companyId,
  stationId = null,
  partnerId = null,
  title,
  beneficiaryInfo,
  beneficiaryBankAccount = '',
  beneficiaryBankName = '',
  reason,
  amount,
  dueDate = null,
  paymentMethod = 'BANK_TRANSFER',
  purchaseOrderId = null,
  purchaseOrderNo = '',
  linkedInvoiceIds = [],
  paymentLineItems = [],
  user = null,
}) {
  const cleanAmount = Math.round(Number(amount || 0));
  if (cleanAmount <= 0) {
    return { data: null, error: 'Số tiền đề nghị thanh toán phải > 0 đ.' };
  }

  const today = getTodayVN();
  const yymm = `${today.slice(2, 4)}${today.slice(5, 7)}`;
  const shortRand = String(Date.now()).slice(-4);
  const requestCode = `DNTT-${yymm}-${shortRand}`;

  const row = {
    company_id: companyId,
    station_id: toUuidOrNull(stationId),
    request_code: requestCode,
    request_type: 'PAYMENT',
    title: String(title || 'Đề nghị thanh toán tiền hàng').trim(),
    beneficiary_info: String(beneficiaryInfo || DEFAULT_FRANCHISE_SUPPLIER).trim(),
    beneficiary_bank_account: String(beneficiaryBankAccount || '').trim() || null,
    beneficiary_bank_name: String(beneficiaryBankName || '').trim() || null,
    reason: String(reason || title || '').trim(),
    partner_id: toUuidOrNull(partnerId),
    amount: cleanAmount,
    status: 'PENDING',
    is_tax_valid: true,
    is_printed: false,
    requester_name: user?.full_name || user?.email || 'Kinh doanh',
    requester_email: user?.email || '',
    approvals: [],
    created_by: toUuidOrNull(user?.id),
    purchase_order_id: toUuidOrNull(purchaseOrderId),
    purchase_order_no: String(purchaseOrderNo || '').trim() || null,
    linked_invoice_ids: Array.isArray(linkedInvoiceIds) ? linkedInvoiceIds : [],
    payment_line_items: Array.isArray(paymentLineItems) ? paymentLineItems : [],
    payment_method: paymentMethod || 'BANK_TRANSFER',
    due_date: dueDate ? String(dueDate).slice(0, 10) : today,
    idempotency_key: purchaseOrderId
      ? `dntt-po:${purchaseOrderId}`
      : `dntt-inv:${makeClientUuid()}`,
  };

  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { id: makeClientUuid(), ...row, created_at: new Date().toISOString() }, error: null };
  }

  // Nếu tạo từ ĐĐH và đã từng có ĐNTT cho ĐĐH đó -> trả về bản ghi hiện hữu (chống trùng)
  if (toUuidOrNull(purchaseOrderId)) {
    const { data: existing } = await supabase
      .from('requests')
      .select('*')
      .eq('company_id', companyId)
      .eq('purchase_order_id', purchaseOrderId)
      .neq('status', 'REJECTED')
      .limit(1)
      .maybeSingle();
    if (existing?.id) {
      return { data: existing, error: null, alreadyExists: true };
    }
  }

  const { data, error } = await supabase
    .from('requests')
    .insert(row)
    .select('*')
    .single();

  if (!error && data?.id && toUuidOrNull(purchaseOrderId)) {
    await supabase
      .from('fuel_purchase_orders')
      .update({ linked_request_id: data.id, updated_at: new Date().toISOString() })
      .eq('id', purchaseOrderId)
      .eq('company_id', companyId);
  }

  return { data: data || null, error: error?.message || null, alreadyExists: false };
}

// =============================================================================
// 6. PRIVATE STORAGE CHO CON DẤU & CHỮ KÝ GIÁM ĐỐC (BUCKET: erp-attachments)
// =============================================================================

export async function uploadDirectorSealAsset({ file, companyId }) {
  if (!file) return { path: null, error: 'Chưa chọn tệp ảnh con dấu / chữ ký.' };
  if (!companyId) return { path: null, error: 'Thiếu companyId.' };
  const mime = String(file.type || '').toLowerCase();
  if (!['image/png', 'image/webp', 'image/jpeg'].includes(mime)) {
    return { path: null, error: 'Chỉ hỗ trợ ảnh PNG, WEBP hoặc JPG (khuyên dùng PNG nền trong suốt).' };
  }
  if (file.size > 2 * 1024 * 1024) {
    return { path: null, error: 'Ảnh con dấu/chữ ký tối đa 2 MB.' };
  }
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { path: null, error: 'Chỉ hỗ trợ lưu Con dấu/Chữ ký trên Supabase Storage.' };
  }

  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const path = `${companyId}/seals/director_seal_${makeClientUuid()}.${ext}`;
  const { data, error } = await supabase.storage
    .from(PRIVATE_STORAGE_BUCKET)
    .upload(path, file, { contentType: mime, cacheControl: '3600', upsert: false });

  if (error) return { path: null, error: error.message || 'Lỗi tải ảnh lên Private Storage.' };
  return { path: data?.path || path, error: null };
}

export async function getDirectorSealSignedUrl(sealPath, expiresSec = 300) {
  const clean = String(sealPath || '').trim().replace(/^\/+/, '');
  if (!clean || clean.toLowerCase().startsWith('data:')) {
    return { signedUrl: null, error: null };
  }
  return createSignedAttachmentUrl(clean, expiresSec);
}
