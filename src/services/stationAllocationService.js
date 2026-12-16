/**
 * stationAllocationService.js — Dịch vụ Supabase & Pure Helpers cho:
 *  1) Ánh xạ Mẫu / Ký hiệu Hóa đơn bán ra → Cửa hàng (`public.station_invoice_serials`)
 *     VD: CH22 có 2 ký hiệu, CH18 có 3 ký hiệu — tự động phân tách doanh thu & xuất kho 100%
 *  2) Phân bổ Hóa đơn mua xăng dầu (1561) / cước vận chuyển (1562) về 1 hoặc nhiều Trạm/Bồn
 *     (`public.purchase_invoice_allocations`) — hỗ trợ xe bồn ghép khoang cho 2 cửa hàng
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { invalidateCachePrefix } from './serviceUtils.js';

const SERIAL_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'template_code',
  'invoice_serial',
  'channel_type',
  'note',
  'is_active',
  'created_by',
  'created_at',
  'updated_at',
].join(', ');

const ALLOCATION_COLUMNS = [
  'id',
  'company_id',
  'purchase_invoice_id',
  'station_id',
  'tank_id',
  'purchase_order_id',
  'allocation_type',
  'item_code',
  'item_name',
  'quantity_liters',
  'amount',
  'ratio_pct',
  'note',
  'created_at',
].join(', ');

export const CHANNEL_TYPE_OPTIONS = [
  { id: 'POS_RETAIL', label: 'Máy tính tiền / Trụ bơm (Từng lần bán)' },
  { id: 'B2B_CONTRACT', label: 'Hóa đơn B2B / Hợp đồng' },
  { id: 'MIXED', label: 'Hỗn hợp (Bán lẻ & B2B)' },
];

export function normalizeInvoiceSerial(raw) {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, '')
    .toUpperCase();
}

/**
 * Tra cứu station_id từ Ký hiệu hóa đơn (hỗ trợ khớp cả dạng có hoặc không có số mẫu "1" ở đầu:
 * VD: "1C26MHS" khớp cả "1C26MHS" lẫn "C26MHS" nếu quy tắc cùng mẫu số).
 */
export function resolveStationByInvoiceSerial(rawSerial, serialRules = [], stations = []) {
  const norm = normalizeInvoiceSerial(rawSerial);
  if (!norm || !Array.isArray(serialRules) || serialRules.length === 0) {
    return { matched: false, stationId: '', stationCode: '', stationName: '', rule: null };
  }

  const activeRules = serialRules.filter((r) => r && r.is_active !== false);

  // 1. Khớp tuyệt đối theo ký hiệu đã chuẩn hóa
  let matchedRule = activeRules.find((r) => normalizeInvoiceSerial(r.invoice_serial) === norm);

  // 2. Fallback khớp kèm template_code (VD: template_code="1" + invoice_serial="C26MHS" vs "1C26MHS")
  if (!matchedRule) {
    matchedRule = activeRules.find((r) => {
      const sNorm = normalizeInvoiceSerial(r.invoice_serial);
      const tNorm = normalizeInvoiceSerial(r.template_code || '1');
      if (!sNorm) return false;
      const combined = sNorm.startsWith(tNorm) ? sNorm : `${tNorm}${sNorm}`;
      const strippedRule = sNorm.startsWith(tNorm) ? sNorm.slice(tNorm.length) : sNorm;
      const strippedIn = norm.startsWith(tNorm) ? norm.slice(tNorm.length) : norm;
      return combined === norm || (strippedRule.length >= 4 && strippedRule === strippedIn);
    });
  }

  if (!matchedRule) {
    return { matched: false, stationId: '', stationCode: '', stationName: '', rule: null };
  }

  const st = (Array.isArray(stations) ? stations : []).find(
    (s) => String(s?.id) === String(matchedRule.station_id)
  );
  return {
    matched: true,
    stationId: String(matchedRule.station_id || ''),
    stationCode: st?.station_code || st?.code || '',
    stationName: st?.station_name || st?.name || '',
    rule: matchedRule,
  };
}

/**
 * Tính toán kiểm tra hợp lệ mảng phân bổ nhiều trạm cho 1 hóa đơn mua vào (xe ghép 2 trạm).
 * - Nếu nhập theo lít (1561): tự tính số tiền phân bổ theo tỷ lệ lít, làm tròn đồng cuối khớp 100% baseDebit.
 * - Nếu nhập theo số tiền (1562 hoặc tự chỉnh tiền): kiểm tra tổng tiền khớp baseDebit (sai số <= 10đ).
 */
export function buildValidatedStationSplits(rawSplits = [], baseDebitAmount = 0, totalInvoiceLiters = 0) {
  const safeBase = Math.round(Number(baseDebitAmount || 0));
  const safeLiters = Number(totalInvoiceLiters || 0);
  const rows = (Array.isArray(rawSplits) ? rawSplits : []).filter(
    (r) => r && r.station_id && (Number(r.quantity_liters || 0) > 0 || Number(r.amount || 0) > 0)
  );

  if (rows.length === 0) {
    return { valid: false, error: 'Chưa có dòng phân bổ trạm hợp lệ.', splits: [] };
  }

  const hasLitersMode = safeLiters > 0 && rows.every((r) => Number(r.quantity_liters || 0) > 0);
  if (hasLitersMode) {
    const sumLiters = rows.reduce((s, r) => s + Number(r.quantity_liters || 0), 0);
    if (Math.abs(sumLiters - safeLiters) > 0.5) {
      return {
        valid: false,
        error: `Tổng lít phân bổ (${sumLiters.toLocaleString('vi-VN')} L) chưa khớp tổng lít hóa đơn (${safeLiters.toLocaleString('vi-VN')} L).`,
        splits: [],
      };
    }

    let allocatedAmt = 0;
    const splits = rows.map((r, idx) => {
      const qty = Number(r.quantity_liters || 0);
      const isLast = idx === rows.length - 1;
      const amt = isLast
        ? Math.max(0, safeBase - allocatedAmt)
        : Math.round((safeBase * qty) / sumLiters);
      allocatedAmt += amt;
      return {
        station_id: r.station_id,
        tank_id: r.tank_id || null,
        purchase_order_id: r.purchase_order_id || null,
        item_code: r.item_code || '',
        item_name: r.item_name || '',
        quantity_liters: Number(qty.toFixed(3)),
        amount: amt,
        note: r.note || '',
      };
    });
    return { valid: true, error: null, splits };
  }

  const sumAmt = rows.reduce((s, r) => s + Math.round(Number(r.amount || 0)), 0);
  if (Math.abs(sumAmt - safeBase) > 10) {
    return {
      valid: false,
      error: `Tổng tiền phân bổ (${sumAmt.toLocaleString('vi-VN')} ₫) chưa khớp giá trị trước thuế (${safeBase.toLocaleString('vi-VN')} ₫).`,
      splits: [],
    };
  }

  const splits = rows.map((r) => ({
    station_id: r.station_id,
    tank_id: r.tank_id || null,
    purchase_order_id: r.purchase_order_id || null,
    item_code: r.item_code || '',
    item_name: r.item_name || '',
    quantity_liters: Number(r.quantity_liters || 0),
    amount: Math.round(Number(r.amount || 0)),
    note: r.note || '',
  }));
  return { valid: true, error: null, splits };
}

// =============================================================================
// SUPABASE CRUD: station_invoice_serials
// =============================================================================

export async function fetchStationInvoiceSerials({ companyId = null } = {}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return { data: [], error: null };
  }
  try {
    const { data, error } = await supabase
      .from('station_invoice_serials')
      .select(SERIAL_COLUMNS)
      .eq('company_id', companyId)
      .order('invoice_serial', { ascending: true });
    if (error) return { data: [], error: error.message };
    return { data: data || [], error: null };
  } catch (err) {
    return { data: [], error: err?.message || 'Lỗi tải bảng ánh xạ ký hiệu hóa đơn.' };
  }
}

export async function upsertStationInvoiceSerialRemote({
  id = null,
  companyId,
  stationId,
  templateCode = '1',
  invoiceSerial,
  channelType = 'MIXED',
  note = '',
  isActive = true,
  createdBy = null,
}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: null, error: 'Chưa kết nối Supabase.' };
  }
  const normSerial = normalizeInvoiceSerial(invoiceSerial);
  if (!normSerial || normSerial.length < 4) {
    return { data: null, error: 'Ký hiệu hóa đơn phải có ít nhất 4 ký tự (VD: 1C26MHS).' };
  }
  if (!companyId || !stationId) {
    return { data: null, error: 'Thiếu thông tin Công ty hoặc Cửa hàng.' };
  }

  const payload = {
    company_id: companyId,
    station_id: stationId,
    template_code: String(templateCode || '1').trim(),
    invoice_serial: normSerial,
    channel_type: channelType || 'MIXED',
    note: String(note || '').trim() || null,
    is_active: isActive !== false,
    updated_at: new Date().toISOString(),
  };
  if (createdBy) payload.created_by = createdBy;

  try {
    const query = id
      ? supabase
          .from('station_invoice_serials')
          .update(payload)
          .eq('id', id)
          .select(SERIAL_COLUMNS)
          .single()
      : supabase
          .from('station_invoice_serials')
          .upsert(payload, { onConflict: 'company_id,invoice_serial' })
          .select(SERIAL_COLUMNS)
          .single();

    const { data, error } = await query;
    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err?.message || 'Không thể lưu ký hiệu hóa đơn.' };
  }
}

export async function deleteStationInvoiceSerialRemote(id) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !id) {
    return { ok: false, error: 'Thiếu ID ký hiệu cần xóa.' };
  }
  try {
    const { error } = await supabase.from('station_invoice_serials').delete().eq('id', id);
    if (error) return { ok: false, error: error.message };
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err?.message || 'Không thể xóa ký hiệu hóa đơn.' };
  }
}

export async function relinkSalesInvoicesBySerialsRemote() {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: null, error: 'Chưa kết nối Supabase.' };
  }
  try {
    const { data, error } = await supabase.rpc('relink_sales_invoices_by_serials_rpc');
    if (error) return { data: null, error: error.message };
    invalidateCachePrefix('gdt:');
    invalidateCachePrefix('vouchers:');
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi đồng bộ lại trạm cho hóa đơn bán ra.' };
  }
}

// =============================================================================
// SUPABASE READ: purchase_invoice_allocations
// =============================================================================

export async function fetchPurchaseInvoiceAllocations({ companyId = null, stationId = null } = {}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return { data: [], error: null };
  }
  try {
    let q = supabase
      .from('purchase_invoice_allocations')
      .select(ALLOCATION_COLUMNS)
      .eq('company_id', companyId)
      .order('created_at', { ascending: false })
      .limit(500);
    if (stationId && stationId !== 'ALL') {
      q = q.eq('station_id', stationId);
    }
    const { data, error } = await q;
    if (error) return { data: [], error: error.message };
    return { data: data || [], error: null };
  } catch (err) {
    return { data: [], error: err?.message || 'Lỗi tải dữ liệu phân bổ hóa đơn mua vào.' };
  }
}
