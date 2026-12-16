/**
 * documentArchiveService.js — Cổng Lưu trữ & Tra cứu Chứng từ Tập trung (100% Supabase)
 * Tuân thủ ARCHITECTURE_RULES.md:
 * - Single Source of Truth trên Supabase PostgreSQL + Private Storage
 * - Không copy trùng dữ liệu gây lệch giữa các phân hệ; mỗi phân hệ giữ bảng gốc chuẩn:
 *     1) public.voucher_vault (Chứng từ lập thủ công / biểu mẫu hành chính / snapshot in ấn)
 *     2) public.vouchers + voucher_lines (Chứng từ kế toán đã hạch toán: PT, PC, BC, BN, HDM, HDB, PNK, PXK, NVK, KHC)
 *     3) public.requests (Đề nghị thanh toán, Đề nghị chi, Tạm ứng, Thanh toán tạm ứng)
 *     4) public.fuel_purchase_requisitions (Đề xuất mua hàng ĐXMH)
 *     5) public.fuel_purchase_orders (Đơn đặt hàng xăng dầu ĐĐH)
 *     6) public.price_adjustments (Quyết định điều hành giá 15h)
 * - Tuyệt đối không lưu RAM ảo / localStorage / base64 vào DB
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import {
  VOUCHER_VAULT_SELECT_COLUMNS,
  VOUCHER_SELECT_COLUMNS,
} from './voucherService.js';
import { REQUEST_COLUMNS } from './stationCashRequestService.js';
import { invalidateCachePrefix } from './serviceUtils.js';

const FUEL_REQUISITION_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'requisition_no',
  'requisition_date',
  'supplier_id',
  'supplier_name',
  'depot_name',
  'expected_delivery_date',
  'discount_schedule_id',
  'items',
  'total_liters',
  'total_amount',
  'reason',
  'status',
  'created_by',
  'created_by_name',
  'approved_by',
  'approved_by_name',
  'approved_at',
  'rejection_reason',
  'created_at',
].join(', ');

const FUEL_ORDER_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'requisition_id',
  'order_no',
  'order_date',
  'supplier_id',
  'supplier_name',
  'depot_name',
  'vehicle_info',
  'receiver_info',
  'delivery_date',
  'payment_terms',
  'discount_schedule_id',
  'items',
  'total_liters',
  'total_amount',
  'status',
  'payment_request_id',
  'payment_request_code',
  'note',
  'created_by',
  'created_by_name',
  'created_at',
].join(', ');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ARCHIVE_FOLDERS = [
  { id: 'ALL', name: 'Tất cả chứng từ', icon: 'ph-stack', codePrefix: '' },
  { id: 'PT', name: '1. Phiếu Thu (PT)', types: ['PT'], icon: 'ph-arrow-down-left', codePrefix: 'PT' },
  { id: 'PC', name: '2. Phiếu Chi (PC)', types: ['PC'], icon: 'ph-arrow-up-right', codePrefix: 'PC' },
  { id: 'BC_BN', name: '3. Ngân hàng (BC / BN)', types: ['BC', 'BN', 'UNC'], icon: 'ph-bank', codePrefix: 'BC' },
  { id: 'HDM_HDB', name: '4. Hóa đơn Mua & Bán', types: ['HDM', 'HDB'], icon: 'ph-receipt', codePrefix: 'HDB' },
  { id: 'NK_XK', name: '5. Nhập / Xuất Kho & KK', types: ['NK', 'XK', 'PNK', 'PXK', 'BBKK'], icon: 'ph-package', codePrefix: 'PNK' },
  { id: 'DNTT_TU', name: '6. ĐNTT & Tạm ứng', types: ['DNTT', 'TU', 'QTTU', 'REQ'], icon: 'ph-hand-coins', codePrefix: 'DNTT' },
  { id: 'PROCUREMENT', name: '7. ĐXMH & Đơn đặt hàng', types: ['DXMH', 'DDH'], icon: 'ph-truck', codePrefix: 'DDH' },
  { id: 'NVK_M16', name: '8. M16, BBĐCCN & NVK', types: ['NVK', 'PKT', 'KHC', 'M16', 'BBDCCN', 'BBGC', 'BBBG', 'CKBM'], icon: 'ph-notebook', codePrefix: 'NVK' },
  { id: 'QDDG', name: '9. QĐ Điều hành giá 15h', types: ['QDDG'], icon: 'ph-currency-circle-dollar', codePrefix: 'QĐDG' },
  { id: 'TT99_DECISION', name: '10. QĐ Biểu mẫu TT99', types: ['DECISION'], icon: 'ph-scales', codePrefix: 'QĐ' },
];

export const resolveArchiveFolderId = (docType, sourceTable = '') => {
  if (sourceTable === 'requests') return 'DNTT_TU';
  if (sourceTable === 'fuel_purchase_orders' || sourceTable === 'fuel_purchase_requisitions') return 'PROCUREMENT';
  if (sourceTable === 'price_adjustments') return 'QDDG';

  const t = String(docType || '').trim().toUpperCase();
  if (t === 'PT') return 'PT';
  if (t === 'PC') return 'PC';
  if (['BC', 'BN', 'UNC'].includes(t)) return 'BC_BN';
  if (['HDM', 'HDB'].includes(t)) return 'HDM_HDB';
  if (['NK', 'XK', 'PNK', 'PXK', 'BBKK'].includes(t)) return 'NK_XK';
  if (['DNTT', 'TU', 'QTTU', 'REQ'].includes(t)) return 'DNTT_TU';
  if (['DXMH', 'DDH'].includes(t)) return 'PROCUREMENT';
  if (t === 'QDDG') return 'QDDG';
  if (t === 'DECISION') return 'TT99_DECISION';
  return 'NVK_M16';
};

const isSafeStoragePath = (p) => {
  if (typeof p !== 'string') return false;
  const s = p.trim();
  if (!s) return false;
  if (/^(data:|blob:|https?:\/\/|javascript:)/i.test(s)) return false;
  if (s.includes('..')) return false;
  return true;
};

const sanitizeAttachmentPaths = (paths) => {
  if (!Array.isArray(paths)) return [];
  return [...new Set(paths.map((p) => String(p || '').trim()).filter(isSafeStoragePath))];
};

const resolveStationUuid = (stationRef, stations = []) => {
  if (!stationRef) return null;
  const s = String(stationRef).trim();
  if (!s || s === 'ALL' || s === 'VP') return null;
  if (UUID_RE.test(s)) return s;
  const matched = (Array.isArray(stations) ? stations : []).find(
    (st) =>
      String(st?.station_code || '').toUpperCase() === s.toUpperCase() ||
      String(st?.code || '').toUpperCase() === s.toUpperCase() ||
      String(st?.id || '') === s
  );
  return matched?.id && UUID_RE.test(String(matched.id)) ? String(matched.id) : null;
};

const resolveStationCodeLabel = (stationRef, stations = []) => {
  if (!stationRef) return 'VP';
  const s = String(stationRef).trim();
  if (!s || s === 'ALL') return 'VP';
  const matched = (Array.isArray(stations) ? stations : []).find(
    (st) =>
      String(st?.id || '') === s ||
      String(st?.station_code || '').toUpperCase() === s.toUpperCase() ||
      String(st?.code || '').toUpperCase() === s.toUpperCase()
  );
  return matched?.station_code || matched?.code || (UUID_RE.test(s) ? 'VP' : s);
};

/**
 * Ghi bền vững 1 chứng từ vào bảng `public.voucher_vault` trên Supabase (UPSERT theo company_id + voucher_no).
 * Không lưu base64 hay RAM ảo.
 */
export async function upsertVoucherVaultRemote(
  voucherData,
  { companyId = null, userProfile = null, stations = [] } = {}
) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: voucherData, error: null, skippedLocalMode: true };
  }

  const resolvedCompanyId = companyId || userProfile?.company_id || voucherData?.company_id || null;
  if (!resolvedCompanyId || !UUID_RE.test(String(resolvedCompanyId))) {
    return { data: null, error: 'Thiếu company_id hợp lệ để lưu chứng từ lên Supabase.' };
  }

  const stationUuid = resolveStationUuid(voucherData?.station_uuid || voucherData?.station_id, stations);
  const stationCode = resolveStationCodeLabel(voucherData?.station_code || voucherData?.station_id, stations);
  const safePaths = sanitizeAttachmentPaths([
    ...(Array.isArray(voucherData?.attachment_paths) ? voucherData.attachment_paths : []),
    ...(Array.isArray(voucherData?.attached_image_urls) ? voucherData.attached_image_urls : []),
  ]);

  const rawVoucherId = voucherData?.voucher_id;
  const safeVoucherId = rawVoucherId && UUID_RE.test(String(rawVoucherId)) ? String(rawVoucherId) : null;
  const rawCreatedBy = userProfile?.id || voucherData?.created_by_id;
  const safeCreatedBy = rawCreatedBy && UUID_RE.test(String(rawCreatedBy)) ? String(rawCreatedBy) : null;

  const voucherDate = String(voucherData?.voucher_date || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const totalAmount = Math.max(0, Math.round(Number(voucherData?.amount ?? voucherData?.total_amount ?? 0)));

  const cleanPayload = {
    station_code: stationCode,
    partner_name: String(voucherData?.partner_name || 'Khách hàng / Đối tác').trim(),
    partner_address: String(voucherData?.partner_address || '').trim(),
    partner_tax_code: String(voucherData?.partner_tax_code || '').trim(),
    reason: String(voucherData?.reason || 'Nghiệp vụ phát sinh').trim(),
    debit_account: String(voucherData?.debit_account || '').trim(),
    credit_account: String(voucherData?.credit_account || '').trim(),
    amount: totalAmount,
    amount_in_words: String(voucherData?.amount_in_words || '').trim(),
    attached_docs_count: Number(voucherData?.attached_docs_count || Math.max(1, safePaths.length)),
    attached_docs_note: String(voucherData?.attached_docs_note || 'Chứng từ gốc kèm theo').trim(),
    items: Array.isArray(voucherData?.items) ? voucherData.items : [],
    lines: Array.isArray(voucherData?.lines) ? voucherData.lines : [],
    source_ref_id: String(voucherData?.source_ref_id || '').trim(),
    created_by_name: String(userProfile?.full_name || userProfile?.name || voucherData?.created_by || 'Kế toán tổng hợp').trim(),
  };

  const dbRow = {
    company_id: resolvedCompanyId,
    station_id: stationUuid,
    voucher_id: safeVoucherId,
    voucher_no: String(voucherData?.voucher_no || '').trim(),
    voucher_type: String(voucherData?.voucher_type || 'NVK').trim().toUpperCase(),
    voucher_date: voucherDate,
    total_amount: totalAmount,
    status: String(voucherData?.doc_status || voucherData?.status || 'POSTED').trim().toUpperCase(),
    payload: cleanPayload,
    attachment_paths: safePaths,
    is_printed: Boolean(voucherData?.is_printed),
    created_by: safeCreatedBy,
    updated_at: new Date().toISOString(),
  };

  try {
    const { data, error } = await supabase
      .from('voucher_vault')
      .upsert(dbRow, { onConflict: 'company_id,voucher_no' })
      .select(VOUCHER_VAULT_SELECT_COLUMNS)
      .single();

    if (error) {
      return { data: null, error: error.message || 'Không thể lưu chứng từ lên Supabase.' };
    }

    invalidateCachePrefix('vouchers:');
    return {
      data: {
        ...cleanPayload,
        ...data,
        station_id: stationCode,
        station_uuid: data.station_id,
        amount: Number(data.total_amount ?? totalAmount),
        doc_status: data.status || 'POSTED',
        created_by: cleanPayload.created_by_name,
        attached_image_urls: Array.isArray(data.attachment_paths) ? data.attachment_paths : safePaths,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi kết nối khi lưu chứng từ vào Supabase.' };
  }
}

const getMonthDateBounds = (monthStr) => {
  if (!monthStr || monthStr === 'ALL' || !/^\d{4}-\d{2}$/.test(monthStr)) {
    return { from: null, to: null };
  }
  const [y, m] = monthStr.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  return {
    from: `${monthStr}-01`,
    to: `${monthStr}-${String(lastDay).padStart(2, '0')}`,
  };
};

/**
 * Truy vấn hợp nhất toàn bộ chứng từ & biểu mẫu in ấn từ Supabase (6 bảng gốc).
 * Không lưu RAM ảo, luôn đọc dữ liệu thật theo quyền RLS của người dùng.
 */
export async function fetchUnifiedDocumentArchive({
  companyId = null,
  month = 'ALL',
  stations = [],
  partners = [],
  limitPerSource = 300,
} = {}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: [], error: null, countsBySource: {} };
  }

  const { from, to } = getMonthDateBounds(month);

  const partnerMap = new Map();
  (Array.isArray(partners) ? partners : []).forEach((p) => {
    if (p?.id) partnerMap.set(String(p.id), p);
  });

  try {
    // 1. voucher_vault
    let qVault = supabase
      .from('voucher_vault')
      .select(VOUCHER_VAULT_SELECT_COLUMNS)
      .order('voucher_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(limitPerSource);
    if (companyId) qVault = qVault.eq('company_id', companyId);
    if (from) qVault = qVault.gte('voucher_date', from);
    if (to) qVault = qVault.lte('voucher_date', to);

    // 2. vouchers (+ voucher_lines)
    let qVouchers = supabase
      .from('vouchers')
      .select(VOUCHER_SELECT_COLUMNS)
      .order('voucher_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(limitPerSource);
    if (companyId) qVouchers = qVouchers.eq('company_id', companyId);
    if (from) qVouchers = qVouchers.gte('voucher_date', from);
    if (to) qVouchers = qVouchers.lte('voucher_date', to);

    // 3. requests (Đề nghị thanh toán / Đề nghị chi / Tạm ứng)
    let qRequests = supabase
      .from('requests')
      .select(REQUEST_COLUMNS)
      .order('created_at', { ascending: false })
      .limit(limitPerSource);
    if (companyId) qRequests = qRequests.eq('company_id', companyId);
    if (from) qRequests = qRequests.gte('created_at', `${from}T00:00:00+07:00`);
    if (to) qRequests = qRequests.lte('created_at', `${to}T23:59:59+07:00`);

    // 4. fuel_purchase_requisitions (Đề xuất mua hàng ĐXMH)
    let qReqs = supabase
      .from('fuel_purchase_requisitions')
      .select(FUEL_REQUISITION_COLUMNS)
      .order('requisition_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(limitPerSource);
    if (companyId) qReqs = qReqs.eq('company_id', companyId);
    if (from) qReqs = qReqs.gte('requisition_date', from);
    if (to) qReqs = qReqs.lte('requisition_date', to);

    // 5. fuel_purchase_orders (Đơn đặt hàng xăng dầu ĐĐH)
    let qOrders = supabase
      .from('fuel_purchase_orders')
      .select(FUEL_ORDER_COLUMNS)
      .order('order_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(limitPerSource);
    if (companyId) qOrders = qOrders.eq('company_id', companyId);
    if (from) qOrders = qOrders.gte('order_date', from);
    if (to) qOrders = qOrders.lte('order_date', to);

    // 6. price_adjustments (Quyết định điều hành giá 15h)
    let qPrices = supabase
      .from('price_adjustments')
      .select(
        'id, company_id, decision_no, bct_dispatch_no, bct_dispatch_date, effective_date, effective_time, effective_at, status, notice_file_path, notice_file_name, published_by_name, created_at, price_adjustment_items(id, item_code, item_name, zone1_old, zone1_new, zone1_diff, zone2_old, zone2_new, zone2_diff, sort_order)'
      )
      .order('effective_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(limitPerSource);
    if (companyId) qPrices = qPrices.eq('company_id', companyId);
    if (from) qPrices = qPrices.gte('effective_date', from);
    if (to) qPrices = qPrices.lte('effective_date', to);

    const [vaultRes, vouchersRes, requestsRes, reqsRes, ordersRes, pricesRes] = await Promise.all([
      qVault,
      qVouchers,
      qRequests,
      qReqs,
      qOrders,
      qPrices,
    ]);

    const errors = [];
    if (vaultRes.error) errors.push(`voucher_vault: ${vaultRes.error.message}`);
    if (vouchersRes.error) errors.push(`vouchers: ${vouchersRes.error.message}`);
    if (requestsRes.error) errors.push(`requests: ${requestsRes.error.message}`);
    if (reqsRes.error) errors.push(`fuel_purchase_requisitions: ${reqsRes.error.message}`);
    if (ordersRes.error) errors.push(`fuel_purchase_orders: ${ordersRes.error.message}`);
    if (pricesRes.error) errors.push(`price_adjustments: ${pricesRes.error.message}`);

    const vaultRows = vaultRes.data || [];
    const voucherRows = vouchersRes.data || [];
    const requestRows = requestsRes.data || [];
    const reqRows = reqsRes.data || [];
    const orderRows = ordersRes.data || [];
    const priceRows = pricesRes.data || [];

    const unified = [];
    const seenVoucherNos = new Set();

    // A. Chứng từ từ public.voucher_vault
    vaultRows.forEach((row) => {
      const p = row.payload && typeof row.payload === 'object' ? row.payload : {};
      const vNo = String(row.voucher_no || '').trim();
      if (vNo) seenVoucherNos.add(vNo.toUpperCase());
      const vType = String(row.voucher_type || 'NVK').toUpperCase();
      const stationCode = p.station_code || resolveStationCodeLabel(row.station_id, stations);
      unified.push({
        ...p,
        id: row.id,
        archive_id: `vault:${row.id}`,
        source_table: 'voucher_vault',
        source_label: 'Kho chứng từ',
        print_kind: 'VOUCHER',
        voucher_id: row.voucher_id || null,
        voucher_no: vNo,
        voucher_type: vType,
        archive_folder: resolveArchiveFolderId(vType, 'voucher_vault'),
        voucher_date: String(row.voucher_date || '').slice(0, 10),
        station_id: stationCode,
        station_uuid: row.station_id || null,
        partner_name: p.partner_name || 'Khách hàng / Đối tác',
        reason: p.reason || 'Chứng từ lưu kho',
        debit_account: p.debit_account || '',
        credit_account: p.credit_account || '',
        amount: Number(row.total_amount ?? p.amount ?? 0),
        attachment_paths: Array.isArray(row.attachment_paths) ? row.attachment_paths : [],
        attached_image_urls: Array.isArray(row.attachment_paths) ? row.attachment_paths : [],
        doc_status: row.status || 'POSTED',
        status: row.status || 'POSTED',
        created_by: p.created_by_name || 'Kế toán tổng hợp',
        created_at: row.created_at,
        raw_record: row,
      });
    });

    // B. Chứng từ kế toán từ public.vouchers (+ voucher_lines)
    voucherRows.forEach((v) => {
      const vNo = String(v.voucher_no || '').trim();
      const vLines = Array.isArray(v.voucher_lines) ? v.voucher_lines : [];
      const debits = [...new Set(vLines.map((l) => l.debit_account).filter(Boolean))].join(', ');
      const credits = [...new Set(vLines.map((l) => l.credit_account).filter(Boolean))].join(', ');
      const partner = v.partner_id ? partnerMap.get(String(v.partner_id)) : null;
      const partnerName = partner?.full_name || partner?.partner_name || partner?.company_name || partner?.name || 'Đối tác / Nội bộ';
      const stationCode = resolveStationCodeLabel(v.station_id, stations);

      // Nếu đã có trong voucher_vault -> bổ sung lines/tài khoản còn thiếu, không tạo dòng trùng
      if (vNo && seenVoucherNos.has(vNo.toUpperCase())) {
        const existing = unified.find((x) => x.source_table === 'voucher_vault' && x.voucher_no.toUpperCase() === vNo.toUpperCase());
        if (existing) {
          if (!existing.debit_account && debits) existing.debit_account = debits;
          if (!existing.credit_account && credits) existing.credit_account = credits;
          if ((!existing.lines || existing.lines.length === 0) && vLines.length > 0) {
            existing.lines = vLines.map((l) => ({ ...l, amount: Number(l.debit_amount || l.credit_amount || 0) }));
          }
          existing.voucher_id = existing.voucher_id || v.id;
        }
        return;
      }
      if (vNo) seenVoucherNos.add(vNo.toUpperCase());

      const vType = String(v.voucher_type || 'NVK').toUpperCase();
      unified.push({
        id: v.id,
        archive_id: `vouchers:${v.id}`,
        source_table: 'vouchers',
        source_label: 'Sổ kế toán',
        print_kind: 'VOUCHER',
        voucher_id: v.id,
        voucher_no: vNo,
        voucher_type: vType,
        archive_folder: resolveArchiveFolderId(vType, 'vouchers'),
        voucher_date: String(v.voucher_date || '').slice(0, 10),
        station_id: stationCode,
        station_uuid: v.station_id || null,
        partner_id: v.partner_id || null,
        partner_name: partnerName,
        partner_tax_code: partner?.tax_code || '',
        partner_address: partner?.address || '',
        reason: v.description || 'Chứng từ kế toán TT99',
        debit_account: debits,
        credit_account: credits,
        amount: Number(v.total_amount || 0),
        lines: vLines.map((l) => ({
          ...l,
          amount: Number(l.debit_amount || l.credit_amount || 0),
        })),
        attachment_paths: Array.isArray(v.attachment_paths) ? v.attachment_paths : [],
        attached_image_urls: Array.isArray(v.attachment_paths) ? v.attachment_paths : [],
        doc_status: v.status || 'POSTED',
        status: v.status || 'POSTED',
        source_module: v.source_module || '',
        created_at: v.created_at,
        raw_record: v,
      });
    });

    // C. Đề nghị thanh toán / Đề nghị chi / Tạm ứng từ public.requests
    requestRows.forEach((req) => {
      const reqType = String(req.request_type || 'DNTT').toUpperCase();
      const docType = reqType.includes('ADVANCE') || reqType === 'TU' ? 'TU' : 'DNTT';
      const stationCode = resolveStationCodeLabel(req.station_id, stations);
      const reqDate = String(req.due_date || req.created_at || '').slice(0, 10);
      const partner = req.partner_id ? partnerMap.get(String(req.partner_id)) : null;
      const beneficiary = req.beneficiary_info || partner?.full_name || partner?.partner_name || req.requester_name || 'Đề nghị chi';
      const paths = req.attachment_path && isSafeStoragePath(req.attachment_path) ? [req.attachment_path] : [];

      unified.push({
        id: req.id,
        archive_id: `requests:${req.id}`,
        source_table: 'requests',
        source_label: 'Đề nghị chi & TT',
        print_kind: 'PROCUREMENT_DNTT',
        voucher_no: req.request_code || `DNTT-${String(req.id).slice(0, 6).toUpperCase()}`,
        voucher_type: docType,
        archive_folder: 'DNTT_TU',
        voucher_date: reqDate,
        station_id: stationCode,
        station_uuid: req.station_id || null,
        partner_name: beneficiary,
        reason: req.title || req.reason || 'Giấy đề nghị thanh toán',
        debit_account: req.disbursed_voucher_no ? 'Đã chi' : '—',
        credit_account: req.payment_method === 'CASH' ? '1111' : '1121',
        amount: Number(req.amount || 0),
        attachment_paths: paths,
        attached_image_urls: paths,
        doc_status: req.status || 'PENDING',
        status: req.status || 'PENDING',
        created_by: req.requester_name || 'Nhân sự đề nghị',
        created_at: req.created_at,
        raw_record: req,
      });
    });

    // D. Đề xuất mua hàng (ĐXMH) từ public.fuel_purchase_requisitions
    reqRows.forEach((r) => {
      const stationCode = resolveStationCodeLabel(r.station_id, stations);
      unified.push({
        id: r.id,
        archive_id: `requisitions:${r.id}`,
        source_table: 'fuel_purchase_requisitions',
        source_label: 'Đề xuất mua hàng',
        print_kind: 'PROCUREMENT_REQ',
        voucher_no: r.requisition_no,
        voucher_type: 'DXMH',
        archive_folder: 'PROCUREMENT',
        voucher_date: String(r.requisition_date || '').slice(0, 10),
        station_id: stationCode,
        station_uuid: r.station_id || null,
        partner_name: r.supplier_name || 'Nhà cung cấp đầu mối',
        reason: r.reason || `Đề xuất nhập ${Math.round(Number(r.total_liters || 0)).toLocaleString('vi-VN')} Lít tại ${r.depot_name || 'Kho đầu mối'}`,
        debit_account: '1561',
        credit_account: '331',
        amount: Number(r.total_amount || 0),
        attachment_paths: [],
        attached_image_urls: [],
        doc_status: r.status || 'PENDING',
        status: r.status || 'PENDING',
        created_by: r.created_by_name || 'Kinh doanh',
        created_at: r.created_at,
        raw_record: r,
      });
    });

    // E. Đơn đặt hàng xăng dầu (ĐĐH) từ public.fuel_purchase_orders
    orderRows.forEach((o) => {
      const stationCode = resolveStationCodeLabel(o.station_id, stations);
      unified.push({
        id: o.id,
        archive_id: `orders:${o.id}`,
        source_table: 'fuel_purchase_orders',
        source_label: 'Đơn đặt hàng',
        print_kind: 'PROCUREMENT_PO',
        voucher_no: o.order_no,
        voucher_type: 'DDH',
        archive_folder: 'PROCUREMENT',
        voucher_date: String(o.order_date || '').slice(0, 10),
        station_id: stationCode,
        station_uuid: o.station_id || null,
        partner_name: o.supplier_name || 'CÔNG TY TNHH MTV PETROLIMEX SÀI GÒN',
        reason: `Đặt hàng ${Math.round(Number(o.total_liters || 0)).toLocaleString('vi-VN')} Lít — ${o.depot_name || 'Kho Petrolimex NB'} (Nhận ${String(o.delivery_date || o.order_date || '').slice(0, 10)})`,
        debit_account: '1561',
        credit_account: '331',
        amount: Number(o.total_amount || 0),
        attachment_paths: [],
        attached_image_urls: [],
        doc_status: o.status || 'DRAFT',
        status: o.status || 'DRAFT',
        created_by: o.created_by_name || 'Kinh doanh',
        created_at: o.created_at,
        raw_record: o,
      });
    });

    // F. Quyết định điều hành giá 15h từ public.price_adjustments
    priceRows.forEach((pa) => {
      const items = Array.isArray(pa.price_adjustment_items) ? pa.price_adjustment_items : [];
      const summary = items
        .slice(0, 3)
        .map((it) => `${it.item_name || it.item_code}: ${Math.round(Number(it.zone1_new || 0)).toLocaleString('vi-VN')}đ`)
        .join(' • ');
      const noticePaths = pa.notice_file_path && isSafeStoragePath(pa.notice_file_path) ? [pa.notice_file_path] : [];

      unified.push({
        id: pa.id,
        archive_id: `prices:${pa.id}`,
        source_table: 'price_adjustments',
        source_label: 'Điều hành giá',
        print_kind: 'PRICE_DECISION',
        voucher_no: pa.decision_no,
        voucher_type: 'QDDG',
        archive_folder: 'QDDG',
        voucher_date: String(pa.effective_date || '').slice(0, 10),
        station_id: 'ALL',
        station_uuid: null,
        partner_name: `CV ${pa.bct_dispatch_no || 'Liên Bộ Công Thương - Tài chính'}`,
        reason: summary || `Quyết định điều chỉnh giá bán lẻ từ ${pa.effective_time || '15:00'} ngày ${pa.effective_date || ''}`,
        debit_account: '—',
        credit_account: '—',
        amount: 0,
        items,
        attachment_paths: noticePaths,
        attached_image_urls: noticePaths,
        attachment_bucket: 'price-notices',
        doc_status: pa.status || 'PUBLISHED',
        status: pa.status || 'PUBLISHED',
        created_by: pa.published_by_name || 'Ban Giám đốc',
        created_at: pa.created_at,
        raw_record: pa,
      });
    });

    unified.sort(
      (a, b) =>
        String(b.voucher_date || '').localeCompare(String(a.voucher_date || '')) ||
        String(b.created_at || '').localeCompare(String(a.created_at || '')) ||
        String(b.voucher_no || '').localeCompare(String(a.voucher_no || ''))
    );

    return {
      data: unified,
      error: errors.length > 0 ? errors.join(' | ') : null,
      countsBySource: {
        voucher_vault: vaultRows.length,
        vouchers: voucherRows.length,
        requests: requestRows.length,
        fuel_purchase_requisitions: reqRows.length,
        fuel_purchase_orders: orderRows.length,
        price_adjustments: priceRows.length,
      },
    };
  } catch (err) {
    return {
      data: [],
      error: err?.message || 'Lỗi tải Kho chứng từ hợp nhất từ Supabase.',
      countsBySource: {},
    };
  }
}
