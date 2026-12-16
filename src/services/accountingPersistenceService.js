/**
 * accountingPersistenceService.js — Lớp lưu trữ Supabase Single Source of Truth cho Đợt 2
 * Tuân thủ ARCHITECTURE_RULES.md:
 * - Không để phình DataContext.jsx; mọi thao tác ghi Supabase đặt gọn trong src/services/
 * - Đảm bảo mọi trạng thái thanh toán hóa đơn, giải ngân ĐNTT, xác nhận nộp tiền NH,
 *   cập nhật đối tác, sửa ca M16 và bút toán điều chỉnh/cuối kỳ đều bền vững sau F5.
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { postManualVoucherBundleRemote } from './voucherService.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (val) => typeof val === 'string' && UUID_REGEX.test(val.trim());

const canUseRemote = () => Boolean(isSupabaseMode() && isSupabaseConfigured && supabase);

export async function syncInvoicePaymentStatusRemote({
  table = 'purchase_invoices',
  invoiceId,
  paidAmount = 0,
  paymentStatus = 'UNPAID',
  voucherNo = null,
  paymentDate = null,
}) {
  if (!canUseRemote() || !isUuid(String(invoiceId || ''))) {
    return { ok: true, skipped: true, error: null };
  }
  const safeTable = table === 'sales_invoices' ? 'sales_invoices' : 'purchase_invoices';
  try {
    const { error } = await supabase
      .from(safeTable)
      .update({
        paid_amount: Math.max(0, Math.round(Number(paidAmount || 0))),
        payment_status: String(paymentStatus || 'UNPAID'),
        paid_voucher_no: voucherNo || null,
        payment_date: paymentDate ? String(paymentDate).slice(0, 10) : null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', invoiceId);
    if (error) return { ok: false, error: error.message };
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err?.message || 'Lỗi đồng bộ trạng thái thanh toán hóa đơn.' };
  }
}

export async function markRequestDisbursedRemote({
  requestId,
  voucherNo,
  voucherId = null,
}) {
  if (!canUseRemote() || !isUuid(String(requestId || ''))) {
    return { ok: true, skipped: true, error: null };
  }
  try {
    const patch = {
      disbursed_voucher_no: voucherNo || null,
      updated_at: new Date().toISOString(),
    };
    if (isUuid(String(voucherId || ''))) {
      patch.disbursed_voucher_id = voucherId;
    }
    const { error } = await supabase.from('requests').update(patch).eq('id', requestId);
    if (error) return { ok: false, error: error.message };
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err?.message || 'Lỗi lưu trạng thái đã chi ĐNTT.' };
  }
}

export async function markRequestPrintedRemote(requestId) {
  if (!canUseRemote() || !isUuid(String(requestId || ''))) {
    return { ok: true, skipped: true, error: null };
  }
  try {
    const { error } = await supabase
      .from('requests')
      .update({ is_printed: true, updated_at: new Date().toISOString() })
      .eq('id', requestId);
    if (error) return { ok: false, error: error.message };
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err?.message || 'Lỗi cập nhật cờ đã in phiếu.' };
  }
}

export async function markShiftBankDepositedRemote({
  shiftId,
  bankAccount = null,
  confirmedBy = null,
}) {
  if (!canUseRemote() || !isUuid(String(shiftId || ''))) {
    return { ok: true, skipped: true, error: null };
  }
  try {
    const { error } = await supabase
      .from('shift_logs')
      .update({
        bank_deposit_status: 'CONFIRMED',
        target_bank_account: bankAccount || null,
        bank_confirmed_at: new Date().toISOString(),
        bank_confirmed_by: isUuid(String(confirmedBy || '')) ? confirmedBy : null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', shiftId);
    if (error) return { ok: false, error: error.message };
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err?.message || 'Lỗi xác nhận nộp tiền ngân hàng cho ca M16.' };
  }
}

export async function updateShiftLogRemote({ shiftId, recalculated }) {
  if (!canUseRemote() || !isUuid(String(shiftId || '')) || !recalculated) {
    return { ok: true, skipped: true, error: null };
  }
  try {
    const patch = {
      opening_cash_balance: Number(recalculated.opening_cash_balance ?? 0),
      egas_revenue: Number(recalculated.egas_revenue ?? 0),
      cash_collected: Number(recalculated.cash_collected ?? recalculated.cash_sales_amount ?? 0),
      qr_collected: Number(recalculated.qr_collected ?? recalculated.customer_bank_transfer ?? 0),
      pos_collected: Number(recalculated.pos_collected ?? recalculated.pos_card_collected ?? 0),
      credit_sales_amount: Number(recalculated.credit_sales_amount ?? 0),
      bank_deposited: Number(recalculated.bank_deposited ?? 0),
      cash_handed_over: Number(recalculated.cash_handed_over ?? 0),
      shift_expense_amount: Number(recalculated.shift_expense_amount ?? 0),
      debt_collected_amount: Number(recalculated.debt_collected_amount ?? 0),
      note: recalculated.note || null,
      updated_at: new Date().toISOString(),
    };
    if (Array.isArray(recalculated.nozzle_readings)) {
      patch.nozzle_readings = recalculated.nozzle_readings;
    }
    const { error } = await supabase.from('shift_logs').update(patch).eq('id', shiftId);
    if (error) return { ok: false, error: error.message };
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err?.message || 'Lỗi cập nhật ca bán hàng trên Supabase.' };
  }
}

export async function upsertPartnerDbRemote({ companyId, partner }) {
  if (!canUseRemote() || !isUuid(String(companyId || '')) || !partner) {
    return { data: null, skipped: true, error: null };
  }
  try {
    const payload = {
      company_id: companyId,
      station_id: isUuid(String(partner.station_id || '')) ? partner.station_id : null,
      partner_code: String(partner.partner_code || partner.customer_code || '').trim().toUpperCase() || `DT-${Date.now().toString().slice(-6)}`,
      partner_name: String(partner.full_name || partner.company_name || partner.partner_name || 'Đối tác').trim(),
      short_name: String(partner.short_name || '').trim() || null,
      tax_code: String(partner.tax_code || '').trim() || null,
      partner_type: String(partner.partner_type || 'CUSTOMER').trim().toUpperCase(),
      is_customer: Boolean(partner.is_customer),
      is_supplier: Boolean(partner.is_supplier),
      address: String(partner.address || '').trim() || null,
      phone: String(partner.phone_number || partner.phone || '').trim() || null,
      credit_limit: Math.max(0, Math.round(Number(partner.credit_limit || 0))),
      credit_limit_liters: Math.max(0, Number(partner.credit_limit_liters || 0)),
      payment_term_days: Math.max(0, Number(partner.payment_term_days || 15)),
      allowed_plates: String(partner.allowed_plates || '').trim() || null,
      opening_debit_131: Number(partner.opening_debit_131 || partner.opening_debt || 0),
      opening_credit_331: Number(partner.opening_credit_331 || 0),
      is_active: partner.is_active !== false,
      updated_at: new Date().toISOString(),
    };

    if (isUuid(String(partner.id || ''))) {
      const { data, error } = await supabase
        .from('partners')
        .update(payload)
        .eq('id', partner.id)
        .select('id, partner_code, partner_name, short_name, tax_code, partner_type')
        .maybeSingle();
      if (error) return { data: null, error: error.message };
      return { data, error: null };
    }

    const { data, error } = await supabase
      .from('partners')
      .upsert(payload, { onConflict: 'company_id,partner_code' })
      .select('id, partner_code, partner_name, short_name, tax_code, partner_type')
      .maybeSingle();
    if (error) return { data: null, error: error.message };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi lưu đối tác lên Supabase.' };
  }
}

export async function updatePartnerShortInfoRemote({ partnerId, partnerCode, shortName }) {
  if (!canUseRemote() || !isUuid(String(partnerId || ''))) {
    return { ok: true, skipped: true, error: null };
  }
  try {
    const { error } = await supabase
      .from('partners')
      .update({
        partner_code: String(partnerCode || '').trim().toUpperCase(),
        short_name: String(shortName || '').trim() || null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', partnerId);
    if (error) return { ok: false, error: error.message };
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err?.message || 'Lỗi cập nhật mã/tên tắt đối tác.' };
  }
}

export async function updatePurchaseInvoiceDbRemote({ invoiceId, payload }) {
  if (!canUseRemote() || !isUuid(String(invoiceId || '')) || !payload) {
    return { ok: true, skipped: true, error: null };
  }
  try {
    const patch = {
      updated_at: new Date().toISOString(),
    };
    if (payload.invoice_no !== undefined) patch.invoice_no = payload.invoice_no;
    if (payload.invoice_serial !== undefined || payload.serial !== undefined) {
      patch.invoice_serial = payload.invoice_serial || payload.serial;
    }
    if (payload.invoice_date !== undefined) patch.invoice_date = payload.invoice_date;
    if (payload.seller_tax_code !== undefined) patch.seller_tax_code = payload.seller_tax_code;
    if (payload.seller_name !== undefined) patch.seller_name = payload.seller_name;
    if (payload.subtotal_amount !== undefined || payload.pre_tax_amount !== undefined) {
      patch.subtotal_amount = Number(payload.subtotal_amount ?? payload.pre_tax_amount ?? 0);
    }
    if (payload.vat_amount !== undefined) patch.vat_amount = Number(payload.vat_amount || 0);
    if (payload.env_tax_amount !== undefined) patch.env_tax_amount = Number(payload.env_tax_amount || 0);
    if (payload.total_amount !== undefined) patch.total_amount = Number(payload.total_amount || 0);
    if (payload.vat_group !== undefined) patch.vat_group = Number(payload.vat_group || 1);
    if (payload.is_cit_deductible !== undefined) patch.is_cit_deductible = Boolean(payload.is_cit_deductible);
    if (payload.posting_mode !== undefined) patch.posting_mode = payload.posting_mode;
    if (payload.station_id && isUuid(String(payload.station_id))) patch.station_id = payload.station_id;

    const { error } = await supabase.from('purchase_invoices').update(patch).eq('id', invoiceId);
    if (error) return { ok: false, error: error.message };
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err?.message || 'Lỗi cập nhật hóa đơn đầu vào.' };
  }
}

export async function upsertSalesInvoicesDbRemote({ companyId, invoices = [], stations = [], createdBy = null }) {
  if (!canUseRemote() || !isUuid(String(companyId || '')) || !Array.isArray(invoices) || invoices.length === 0) {
    return { ok: true, skipped: true, count: 0, error: null };
  }
  try {
    const rows = invoices
      .filter((inv) => inv && !inv.posted_to_ledger && inv.invoice_no)
      .map((inv) => {
        const matchedSt = (stations || []).find(
          (s) =>
            (inv.station_id && String(s.id) === String(inv.station_id)) ||
            (inv.station_code && s.station_code === inv.station_code)
        );
        return {
          company_id: companyId,
          station_id: isUuid(String(matchedSt?.id || inv.station_id || ''))
            ? matchedSt?.id || inv.station_id
            : null,
          invoice_no: String(inv.invoice_no).trim(),
          invoice_serial: String(inv.invoice_serial || inv.serial || '').trim() || null,
          invoice_date: String(inv.invoice_date || '').slice(0, 10) || null,
          customer_id: isUuid(String(inv.matched_customer_id || inv.customer_id || ''))
            ? inv.matched_customer_id || inv.customer_id
            : null,
          buyer_tax_code: inv.buyer_tax_code || null,
          buyer_name: inv.buyer_name || null,
          subtotal_amount: Number(inv.subtotal_amount ?? inv.pre_tax_amount ?? 0),
          env_tax_amount: Number(inv.env_tax_amount ?? 0),
          vat_amount: Number(inv.vat_amount ?? inv.total_vat ?? 0),
          total_amount: Number(inv.total_amount ?? inv.amount_after_vat ?? 0),
          items: Array.isArray(inv.lines) ? inv.lines : Array.isArray(inv.items) ? inv.items : [],
          status: inv.status || 'DRAFT',
          created_by: isUuid(String(createdBy || '')) ? createdBy : null,
          idempotency_key:
            inv.idempotency_key ||
            inv.unique_key ||
            `sinv:${companyId}:${inv.invoice_serial || inv.serial || ''}:${inv.invoice_no}`,
          updated_at: new Date().toISOString(),
        };
      });

    if (rows.length === 0) return { ok: true, count: 0, error: null };

    const { error } = await supabase
      .from('sales_invoices')
      .upsert(rows, { onConflict: 'idempotency_key' });
    if (error) return { ok: false, count: 0, error: error.message };
    return { ok: true, count: rows.length, error: null };
  } catch (err) {
    return { ok: false, count: 0, error: err?.message || 'Lỗi lưu hóa đơn bán ra lên Supabase.' };
  }
}

export async function postPeriodOrAdjustmentVoucherRemote({
  voucherType = 'NVK',
  voucherDate,
  description,
  stationId = null,
  partnerId = null,
  partnerName = '',
  isAuto = true,
  sourceModule = 'GeneralAccounting',
  sourceRefId = null,
  idempotencyKey = null,
  lines = [],
  stations = [],
  partners = [],
  b2bCustomers = [],
}) {
  if (!canUseRemote()) {
    return { data: null, error: null, skipped: true };
  }
  return postManualVoucherBundleRemote({
    voucherType,
    voucherDate,
    description,
    stationId,
    partnerId,
    partnerName,
    isAuto,
    sourceModule,
    sourceRefId,
    idempotencyKey,
    lines,
    stations,
    partners,
    b2bCustomers,
  });
}
