/**
 * paymentRequestService.js — Dịch vụ Đề nghị thanh toán liên kết Hóa đơn & In trọn bộ hồ sơ trình ký A4
 * Tuân thủ AGENTS.md: tách rời khỏi DataContext.jsx, đọc/ghi trực tiếp Supabase PostgreSQL + Private Storage.
 */
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import {
  ATTACHMENT_FOLDERS,
  invalidateCachePrefix,
  uploadPrivateAttachment,
  deletePrivateAttachment,
  createSignedAttachmentUrl,
} from './serviceUtils.js';

/**
 * Lấy danh sách Hóa đơn đầu vào hợp lệ để chọn lập Đề nghị thanh toán (kèm trạng thái đã thanh toán / đã lập ĐNTT)
 */
export const fetchPayableInboundInvoices = async ({
  companyId = null,
  existingRequests = [],
  limit = 400,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return { items: [], error: null };
  }

  try {
    const [gdtRes, piRes] = await Promise.all([
      supabase
        .from('gdt_invoices')
        .select(
          'id, direction, invoice_series, invoice_no, invoice_date, seller_tax_code, seller_name, buyer_tax_code, buyer_name, total_before_tax, env_tax_amount, total_tax, total_amount, items, tct_status, accounting_status, linked_voucher_id, linked_purchase_invoice_id, xml_storage_path, pdf_storage_path, station_id'
        )
        .eq('company_id', companyId)
        .eq('direction', 'INBOUND')
        .order('invoice_date', { ascending: false })
        .limit(limit),
      supabase
        .from('purchase_invoices')
        .select('id, invoice_no, invoice_date, seller_name, seller_tax_code, supplier_id, total_amount, paid_amount, payment_status, paid_voucher_no, voucher_id, station_id, status')
        .eq('company_id', companyId)
        .neq('status', 'REVERSED')
        .order('invoice_date', { ascending: false })
        .limit(limit),
    ]);

    if (gdtRes.error) {
      return { items: [], error: gdtRes.error.message };
    }

    const piById = new Map();
    (piRes.data || []).forEach((p) => {
      piById.set(String(p.id), p);
    });

    // Tìm các hóa đơn đã nằm trong 1 ĐNTT khác chưa bị từ chối
    const reqByInvoiceId = new Map();
    (Array.isArray(existingRequests) ? existingRequests : []).forEach((req) => {
      if (!req || req.status === 'REJECTED') return;
      const ids = Array.isArray(req.linked_invoice_ids) ? req.linked_invoice_ids : [];
      ids.forEach((rawId) => {
        const key = typeof rawId === 'object' ? String(rawId?.id || '') : String(rawId || '');
        if (key && !reqByInvoiceId.has(key)) {
          reqByInvoiceId.set(key, {
            request_id: req.id,
            request_code: req.request_code,
            status: req.status,
          });
        }
      });
    });

    const items = (gdtRes.data || [])
      .filter((g) => !['CANCELLED', 'REPLACED', '5', '6'].includes(String(g.tct_status || '').toUpperCase()))
      .map((g) => {
        const pi = g.linked_purchase_invoice_id ? piById.get(String(g.linked_purchase_invoice_id)) : null;
        const total = Math.round(Number(g.total_amount || pi?.total_amount || 0));
        const paid = Math.round(Number(pi?.paid_amount || 0));
        const remaining = Math.max(0, total - paid);
        const existingReq = reqByInvoiceId.get(String(g.id)) || (pi ? reqByInvoiceId.get(String(pi.id)) : null);
        return {
          id: g.id,
          purchase_invoice_id: pi?.id || g.linked_purchase_invoice_id || null,
          voucher_id: g.linked_voucher_id || pi?.voucher_id || null,
          supplier_id: pi?.supplier_id || null,
          station_id: g.station_id || pi?.station_id || null,
          invoice_series: g.invoice_series || '',
          invoice_no: g.invoice_no || '',
          invoice_ref: `${g.invoice_series ? `${g.invoice_series}/` : ''}${g.invoice_no || ''}`,
          invoice_date: g.invoice_date || '',
          seller_name: g.seller_name || pi?.seller_name || 'Nhà cung cấp',
          seller_tax_code: g.seller_tax_code || pi?.seller_tax_code || '',
          total_before_tax: Math.round(Number(g.total_before_tax || 0)),
          env_tax_amount: Math.round(Number(g.env_tax_amount || 0)),
          total_tax: Math.round(Number(g.total_tax || 0)),
          total_amount: total,
          paid_amount: paid,
          remaining_amount: remaining,
          payment_status: pi?.payment_status || (remaining <= 0 && total > 0 ? 'PAID' : 'UNPAID'),
          paid_voucher_no: pi?.paid_voucher_no || '',
          accounting_status: g.accounting_status || 'UNPOSTED',
          items: Array.isArray(g.items) ? g.items : [],
          existing_request: existingReq || null,
        };
      });

    return { items, error: null };
  } catch (err) {
    return { items: [], error: err?.message || 'Lỗi tải danh sách hóa đơn đầu vào.' };
  }
};

/**
 * Tải trọn bộ tài liệu liên quan cho 1 Đề nghị thanh toán để In trọn bộ A4 trình sếp ký:
 *   - Hóa đơn GTGT đầu vào (`gdt_invoices`)
 *   - Hóa đơn mua hàng / Phiếu nhập kho (`purchase_invoices`)
 *   - Đơn đặt hàng (`fuel_purchase_orders`)
 *   - Signed URL ảnh đính kèm & ảnh bằng chứng ký giấy / Zalo
 */
export const fetchPaymentPackageDocs = async (request, { companyId = null } = {}) => {
  if (!request) {
    return { gdtInvoices: [], purchaseInvoices: [], purchaseOrder: null, attachmentUrl: '', approvalProofUrl: '' };
  }

  const rawIds = Array.isArray(request.linked_invoice_ids) ? request.linked_invoice_ids : [];
  const invoiceIds = rawIds
    .map((item) => (typeof item === 'object' ? item?.id || item?.invoice_id : item))
    .map((v) => String(v || '').trim())
    .filter((v) => /^[0-9a-f-]{36}$/i.test(v));

  let gdtInvoices = [];
  let purchaseInvoices = [];
  let purchaseOrder = null;
  let attachmentUrl = '';
  let approvalProofUrl = '';

  if (isSupabaseMode() && isSupabaseConfigured && supabase && companyId) {
    const tasks = [];

    if (invoiceIds.length > 0) {
      tasks.push(
        supabase
          .from('gdt_invoices')
          .select('*')
          .eq('company_id', companyId)
          .or(`id.in.(${invoiceIds.join(',')}),linked_purchase_invoice_id.in.(${invoiceIds.join(',')})`)
          .then(({ data }) => {
            if (Array.isArray(data)) gdtInvoices = data;
          })
      );

      tasks.push(
        supabase
          .from('purchase_invoices')
          .select('*')
          .eq('company_id', companyId)
          .in('id', invoiceIds)
          .then(({ data }) => {
            if (Array.isArray(data)) purchaseInvoices = data;
          })
      );
    }

    if (request.purchase_order_id || request.purchase_order_no) {
      let poQuery = supabase
        .from('fuel_purchase_orders')
        .select('*')
        .eq('company_id', companyId)
        .limit(1);
      if (request.purchase_order_id) {
        poQuery = poQuery.eq('id', request.purchase_order_id);
      } else {
        poQuery = poQuery.eq('order_no', request.purchase_order_no);
      }
      tasks.push(
        poQuery.maybeSingle().then(({ data }) => {
          if (data) purchaseOrder = data;
        })
      );
    }

    if (request.attachment_path) {
      tasks.push(
        createSignedAttachmentUrl(request.attachment_path).then((res) => {
          if (res?.signedUrl || res?.url) attachmentUrl = res.signedUrl || res.url;
        })
      );
    }

    if (request.approval_proof_path) {
      tasks.push(
        createSignedAttachmentUrl(request.approval_proof_path).then((res) => {
          if (res?.signedUrl || res?.url) approvalProofUrl = res.signedUrl || res.url;
        })
      );
    }

    await Promise.all(tasks);

    // Nếu gdtInvoices có linked_purchase_invoice_id chưa nằm trong purchaseInvoices -> tải bổ sung để in PNK
    const linkedPiIds = gdtInvoices
      .map((g) => g.linked_purchase_invoice_id)
      .filter((id) => id && !purchaseInvoices.some((p) => String(p.id) === String(id)));

    if (linkedPiIds.length > 0) {
      const { data: extraPi } = await supabase
        .from('purchase_invoices')
        .select('*')
        .eq('company_id', companyId)
        .in('id', linkedPiIds);
      if (Array.isArray(extraPi)) {
        purchaseInvoices = [...purchaseInvoices, ...extraPi];
      }
    }
  }

  return {
    gdtInvoices,
    purchaseInvoices,
    purchaseOrder,
    attachmentUrl,
    approvalProofUrl,
  };
};

/**
 * Xác nhận Giám đốc đã ký duyệt trên bản giấy A4 hoặc duyệt qua Zalo (Migration 035).
 * Hỗ trợ upload ảnh chụp bản ký giấy / ảnh Zalo lên Private Storage Bucket (không lưu base64).
 */
export const confirmOfflineDirectorApproval = async ({
  requestId,
  channel = 'PAPER_SIGNED',
  proofFile = null,
  note = '',
  companyId = null,
  stationId = null,
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { request_id: requestId, status: 'APPROVED', approval_channel: channel }, error: null };
  }

  let uploadedPath = null;
  try {
    if (proofFile && companyId) {
      const upRes = await uploadPrivateAttachment({
        file: proofFile,
        companyId,
        stationSegment: stationId || 'VP',
        folder: ATTACHMENT_FOLDERS.REQUESTS,
        compressImage: true,
      });
      if (upRes.error || !upRes.path) {
        return { data: null, error: upRes.error || 'Không tải được ảnh bằng chứng lên Supabase Storage.' };
      }
      uploadedPath = upRes.path;
    }

    const { data, error } = await supabase.rpc('confirm_offline_director_approval_rpc', {
      p_request_id: requestId,
      p_channel: channel,
      p_proof_path: uploadedPath,
      p_note: note || null,
    });

    if (error) {
      if (uploadedPath) await deletePrivateAttachment(uploadedPath);
      return { data: null, error: error.message };
    }

    invalidateCachePrefix('requests:');
    return { data, error: null };
  } catch (err) {
    if (uploadedPath) await deletePrivateAttachment(uploadedPath);
    return { data: null, error: err?.message || 'Lỗi xác nhận duyệt giấy / Zalo.' };
  }
};

/**
 * Gắn số chứng từ đã chi (từ Sao kê NH / Phiếu chi) vào ĐNTT -> tự đóng PAID & hóa đơn liên kết (chống hạch toán trùng)
 */
export const linkExistingVoucherToRequest = async (requestId, voucherNo) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { request_id: requestId, status: 'PAID', disbursed_voucher_no: voucherNo }, error: null };
  }

  const { data, error } = await supabase.rpc('link_existing_voucher_to_request_rpc', {
    p_request_id: requestId,
    p_voucher_no: String(voucherNo || '').trim(),
  });

  if (!error) {
    invalidateCachePrefix('requests:');
    invalidateCachePrefix('reports:');
  }
  return { data, error: error ? error.message : null };
};
