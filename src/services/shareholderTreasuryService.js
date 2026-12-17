/**
 * shareholderTreasuryService.js — Sổ Quản Trị Vốn Thực 2 Sếp & Truy Vết Tiền Giải Ngân Dư NCC
 *
 * Nguyên tắc kiến trúc (ARCHITECTURE_RULES.md):
 * - 100% Single Source of Truth trên Supabase (`shareholder_profiles`, `shareholder_capital_txs`, `supplier_disbursement_audits`).
 * - Tách bạch 100% khỏi Sổ Kế Toán Thuế TT99/2025/TT-BTC (không ghi vào journal_entries, không làm sai lệch BCTC thuế).
 * - Tất cả truy vấn chọn cột tường minh (không select('*')) để tối ưu băng thông Supabase.
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { isPostedJournalEntry, normalizeDateStr } from '../utils/periodBalanceEngine.js';

const PROFILE_COLUMNS = [
  'id',
  'company_id',
  'full_name',
  'role_label',
  'ownership_percent',
  'cutoff_date',
  'opening_real_capital',
  'cutoff_breakdown',
  'note',
  'is_active',
  'created_by',
  'created_at',
  'updated_at',
].join(', ');

const TX_COLUMNS = [
  'id',
  'company_id',
  'shareholder_id',
  'tx_date',
  'tx_type',
  'direction',
  'amount',
  'bank_account_code',
  'related_partner_name',
  'reference_no',
  'note',
  'created_by',
  'created_by_name',
  'created_at',
  'updated_at',
].join(', ');

const AUDIT_COLUMNS = [
  'id',
  'company_id',
  'partner_id',
  'partner_code',
  'partner_name',
  'as_of_date',
  'total_bank_paid_and_disbursed',
  'total_invoiced_amount',
  'supplier_confirmed_deposit',
  'cash_refunded_to_owner',
  'savings_deposited_amount',
  'unaccounted_outside_cash',
  'owner_shareholder_id',
  'note',
  'created_by',
  'created_by_name',
  'created_at',
  'updated_at',
].join(', ');

export const SHAREHOLDER_TX_TYPES = [
  {
    id: 'CAPITAL_IN',
    label: 'Góp vốn thêm bằng tiền thật',
    defaultDirection: 'IN',
    badgeTone: 'emerald',
  },
  {
    id: 'LOAN_COLLATERAL_IN',
    label: 'Giải ngân vay NH bằng tài sản riêng nộp vào Cty',
    defaultDirection: 'IN',
    badgeTone: 'blue',
  },
  {
    id: 'EXPENSE_PAID_FOR_CO',
    label: 'Chi hộ công ty bằng tiền cá nhân',
    defaultDirection: 'IN',
    badgeTone: 'teal',
  },
  {
    id: 'PROFIT_SHARE',
    label: 'Chia lãi quản trị kỳ này',
    defaultDirection: 'IN',
    badgeTone: 'emerald',
  },
  {
    id: 'SAVINGS_RETURN',
    label: 'Tất toán tiết kiệm / Nộp hoàn tiền về TK Cty',
    defaultDirection: 'IN',
    badgeTone: 'emerald',
  },
  {
    id: 'DRAW_CASH',
    label: 'Rút tiền mặt / Chuyển về cá nhân',
    defaultDirection: 'OUT',
    badgeTone: 'amber',
  },
  {
    id: 'SUPPLIER_REFUND_CASH',
    label: 'NCC hoàn tiền giải ngân thừa đưa trực tiếp cho Sếp',
    defaultDirection: 'OUT',
    badgeTone: 'rose',
  },
  {
    id: 'SAVINGS_HOLD',
    label: 'Cầm tiền gửi tiết kiệm (tách riêng ngoài TK công ty)',
    defaultDirection: 'OUT',
    badgeTone: 'purple',
  },
  {
    id: 'ADJUSTMENT',
    label: 'Điều chỉnh đối chiếu vốn nội bộ',
    defaultDirection: 'IN',
    badgeTone: 'slate',
  },
];

export const SHAREHOLDER_TX_TYPE_MAP = Object.fromEntries(
  SHAREHOLDER_TX_TYPES.map((t) => [t.id, t])
);

export function getDefaultDirectionForTxType(txType) {
  return SHAREHOLDER_TX_TYPE_MAP[txType]?.defaultDirection || 'IN';
}

/**
 * Pure engine: Tính số dư vốn thực & tổng hợp dòng tiền cho từng Sếp / Cổ đông.
 */
export function computeShareholderLedgers(profiles = [], txs = []) {
  const safeProfiles = Array.isArray(profiles) ? profiles : [];
  const safeTxs = Array.isArray(txs) ? txs : [];

  const txByShareholder = new Map();
  safeTxs.forEach((tx) => {
    if (!tx || !tx.shareholder_id) return;
    const key = String(tx.shareholder_id);
    if (!txByShareholder.has(key)) txByShareholder.set(key, []);
    txByShareholder.get(key).push(tx);
  });

  const rows = safeProfiles.map((p) => {
    const myTxs = txByShareholder.get(String(p.id)) || [];
    const openingRealCapital = Math.round(Number(p.opening_real_capital || 0));

    let totalIn = 0;
    let totalOut = 0;
    let totalLoanCollateralIn = 0;
    let totalSupplierRefundHeld = 0;
    let totalSavingsHeld = 0;
    let totalSavingsReturned = 0;
    let totalCashDrawn = 0;
    let totalProfitShared = 0;

    myTxs.forEach((tx) => {
      const amt = Math.max(0, Math.round(Number(tx.amount || 0)));
      const dir = String(tx.direction || getDefaultDirectionForTxType(tx.tx_type)).toUpperCase();
      if (dir === 'OUT') {
        totalOut += amt;
      } else {
        totalIn += amt;
      }

      if (tx.tx_type === 'LOAN_COLLATERAL_IN') totalLoanCollateralIn += amt;
      if (tx.tx_type === 'SUPPLIER_REFUND_CASH') totalSupplierRefundHeld += amt;
      if (tx.tx_type === 'SAVINGS_HOLD') totalSavingsHeld += amt;
      if (tx.tx_type === 'SAVINGS_RETURN') totalSavingsReturned += amt;
      if (tx.tx_type === 'DRAW_CASH') totalCashDrawn += amt;
      if (tx.tx_type === 'PROFIT_SHARE') totalProfitShared += amt;
    });

    const netSavingsHeld = Math.max(0, totalSavingsHeld - totalSavingsReturned);
    const netRealCapital = openingRealCapital + totalIn - totalOut;

    return {
      ...p,
      openingRealCapital,
      totalIn,
      totalOut,
      totalLoanCollateralIn,
      totalSupplierRefundHeld,
      netSavingsHeld,
      totalCashDrawn,
      totalProfitShared,
      netRealCapital,
      txCount: myTxs.length,
    };
  });

  const summary = rows.reduce(
    (acc, r) => ({
      totalOpeningRealCapital: acc.totalOpeningRealCapital + r.openingRealCapital,
      totalIn: acc.totalIn + r.totalIn,
      totalOut: acc.totalOut + r.totalOut,
      totalNetRealCapital: acc.totalNetRealCapital + r.netRealCapital,
      totalLoanCollateralIn: acc.totalLoanCollateralIn + r.totalLoanCollateralIn,
      totalSupplierRefundHeld: acc.totalSupplierRefundHeld + r.totalSupplierRefundHeld,
      totalNetSavingsHeld: acc.totalNetSavingsHeld + r.netSavingsHeld,
      totalCashDrawn: acc.totalCashDrawn + r.totalCashDrawn,
    }),
    {
      totalOpeningRealCapital: 0,
      totalIn: 0,
      totalOut: 0,
      totalNetRealCapital: 0,
      totalLoanCollateralIn: 0,
      totalSupplierRefundHeld: 0,
      totalNetSavingsHeld: 0,
      totalCashDrawn: 0,
    }
  );

  return { rows, summary };
}

/**
 * Pure engine: Tính chênh lệch Tiền giải ngân thừa & Tiền chưa giải trình đang ở ngoài cho 1 NCC.
 */
export function computeAuditOutsideCash({
  totalBankPaidAndDisbursed = 0,
  totalInvoicedAmount = 0,
  supplierConfirmedDeposit = 0,
  cashRefundedToOwner = 0,
  savingsDepositedAmount = 0,
}) {
  const paid = Math.max(0, Math.round(Number(totalBankPaidAndDisbursed || 0)));
  const invoiced = Math.max(0, Math.round(Number(totalInvoicedAmount || 0)));
  const deposit = Math.max(0, Math.round(Number(supplierConfirmedDeposit || 0)));
  const refunded = Math.max(0, Math.round(Number(cashRefundedToOwner || 0)));
  const savings = Math.max(0, Math.round(Number(savingsDepositedAmount || 0)));

  const excessOverInvoice = Math.max(0, paid - invoiced);
  const payableRemaining = Math.max(0, invoiced - paid);
  const unaccountedOutsideCash = excessOverInvoice - deposit - refunded - savings;

  return {
    paid,
    invoiced,
    deposit,
    refunded,
    savings,
    excessOverInvoice,
    payableRemaining,
    unaccountedOutsideCash,
  };
}

/**
 * Pure engine: Quét Sổ Cái TK 331 (đã POSTED đến asOfDate) để tự động phát hiện
 * các NCC có Tổng tiền đã CK / Giải ngân (Nợ 331) vượt Tổng hóa đơn mua vào (Có 331).
 */
export function computeSupplierExcessDisbursements({
  journalEntries = [],
  partners = [],
  openingBalances = {},
  asOfDate = '',
}) {
  const normAsOf = normalizeDateStr(asOfDate);
  const partnerByKey = new Map();
  (Array.isArray(partners) ? partners : []).forEach((p) => {
    if (!p) return;
    const keys = [
      p.id,
      p.partner_code,
      p.code,
      p.tax_code,
    ]
      .filter(Boolean)
      .map((k) => String(k).trim().toUpperCase());
    keys.forEach((k) => partnerByKey.set(k, p));
  });

  const map = new Map();
  const ensureBucket = (rawKey, fallbackName = '') => {
    const normKey = String(rawKey || '').trim();
    const upperKey = normKey.toUpperCase();
    const matchedPartner = partnerByKey.get(upperKey) || null;
    const canonicalKey = matchedPartner?.id
      ? String(matchedPartner.id)
      : upperKey || 'UNKNOWN_SUPPLIER';

    if (!map.has(canonicalKey)) {
      map.set(canonicalKey, {
        partner_id: matchedPartner?.id || null,
        partner_code:
          matchedPartner?.partner_code ||
          matchedPartner?.code ||
          normKey ||
          'CHUA_GAN_MA',
        partner_name:
          matchedPartner?.partner_name ||
          matchedPartner?.name ||
          fallbackName ||
          normKey ||
          'Nhà cung cấp chưa rõ',
        openingDebit331: 0,
        openingCredit331: 0,
        periodDebit331: 0,
        periodCredit331: 0,
        txCount: 0,
      });
    }
    return map.get(canonicalKey);
  };

  // 1. Số dư đầu kỳ TK 331 theo đối tượng (nếu có trong openingBalances.partners)
  const openPartners = Array.isArray(openingBalances?.partners)
    ? openingBalances.partners
    : [];
  openPartners.forEach((op) => {
    const acc = String(op.account_code || '').trim();
    if (!acc.startsWith('331')) return;
    const bucket = ensureBucket(
      op.partner_id || op.partner_code,
      op.partner_name || ''
    );
    bucket.openingDebit331 += Math.max(0, Math.round(Number(op.opening_debit || 0)));
    bucket.openingCredit331 += Math.max(0, Math.round(Number(op.opening_credit || 0)));
  });

  // 2. Phát sinh Sổ Cái TK 331 đã ghi sổ (POSTED) đến asOfDate
  (Array.isArray(journalEntries) ? journalEntries : []).forEach((je) => {
    if (!isPostedJournalEntry(je)) return;
    const eDate = normalizeDateStr(je.entry_date || je.date);
    if (normAsOf && eDate && eDate > normAsOf) return;

    const dAcc = String(je.debit_account || '').trim();
    const cAcc = String(je.credit_account || '').trim();
    const isDr331 = dAcc === '331' || dAcc.startsWith('331');
    const isCr331 = cAcc === '331' || cAcc.startsWith('331');
    if (!isDr331 && !isCr331) return;

    const drAmt = Math.max(0, Math.round(Number(je.debit_amount ?? je.amount ?? 0)));
    const crAmt = Math.max(0, Math.round(Number(je.credit_amount ?? je.amount ?? 0)));

    if (isDr331 && drAmt > 0) {
      const key = je.partner_id || je.partner_code || je.from_partner || 'CHUA_GAN_NCC';
      const bucket = ensureBucket(key, je.partner_name || '');
      bucket.periodDebit331 += drAmt;
      bucket.txCount += 1;
    }

    if (isCr331 && crAmt > 0) {
      const key =
        je.partner_credit_id ||
        je.partner_id ||
        je.partner_code ||
        je.to_partner ||
        'CHUA_GAN_NCC';
      const bucket = ensureBucket(key, je.partner_name || '');
      bucket.periodCredit331 += crAmt;
      bucket.txCount += 1;
    }
  });

  return Array.from(map.values())
    .map((item) => {
      const totalDebit331 = item.openingDebit331 + item.periodDebit331;
      const totalCredit331 = item.openingCredit331 + item.periodCredit331;
      const excessOverInvoice = Math.max(0, totalDebit331 - totalCredit331);
      const payableRemaining = Math.max(0, totalCredit331 - totalDebit331);
      return {
        ...item,
        totalDebit331,
        totalCredit331,
        excessOverInvoice,
        payableRemaining,
      };
    })
    .filter((item) => item.totalDebit331 > 0 || item.totalCredit331 > 0)
    .sort((a, b) => {
      if (b.excessOverInvoice !== a.excessOverInvoice) {
        return b.excessOverInvoice - a.excessOverInvoice;
      }
      return b.totalDebit331 - a.totalDebit331;
    });
}

function assertSupabaseReady() {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    throw new Error('Chức năng Sổ Vốn Thực 2 Sếp yêu cầu kết nối Supabase.');
  }
}

export async function fetchShareholderTreasuryBundle(companyId) {
  assertSupabaseReady();
  if (!companyId) {
    return { profiles: [], txs: [], audits: [] };
  }

  const [profRes, txRes, auditRes] = await Promise.all([
    supabase
      .from('shareholder_profiles')
      .select(PROFILE_COLUMNS)
      .eq('company_id', companyId)
      .eq('is_active', true)
      .order('created_at', { ascending: true }),
    supabase
      .from('shareholder_capital_txs')
      .select(TX_COLUMNS)
      .eq('company_id', companyId)
      .order('tx_date', { ascending: false })
      .order('created_at', { ascending: false }),
    supabase
      .from('supplier_disbursement_audits')
      .select(AUDIT_COLUMNS)
      .eq('company_id', companyId)
      .order('as_of_date', { ascending: false })
      .order('created_at', { ascending: false }),
  ]);

  if (profRes.error) {
    throw new Error(`Không tải được danh sách Sếp/Cổ đông: ${profRes.error.message}`);
  }
  if (txRes.error) {
    throw new Error(`Không tải được sổ dòng tiền Sếp: ${txRes.error.message}`);
  }
  if (auditRes.error) {
    throw new Error(`Không tải được bảng truy vết giải ngân NCC: ${auditRes.error.message}`);
  }

  return {
    profiles: profRes.data || [],
    txs: txRes.data || [],
    audits: auditRes.data || [],
  };
}

export async function upsertShareholderProfile(payload) {
  assertSupabaseReady();
  const row = {
    company_id: payload.company_id,
    full_name: String(payload.full_name || '').trim(),
    role_label: String(payload.role_label || 'Cổ đông góp vốn').trim(),
    ownership_percent: Number(payload.ownership_percent ?? 50),
    cutoff_date: payload.cutoff_date,
    opening_real_capital: Math.round(Number(payload.opening_real_capital || 0)),
    cutoff_breakdown: payload.cutoff_breakdown || {},
    note: payload.note ? String(payload.note).trim() : null,
    is_active: true,
    updated_at: new Date().toISOString(),
  };

  if (!row.company_id) throw new Error('Thiếu company_id.');
  if (!row.full_name) throw new Error('Vui lòng nhập họ tên Sếp / Cổ đông.');

  if (payload.id) {
    const { data, error } = await supabase
      .from('shareholder_profiles')
      .update(row)
      .eq('id', payload.id)
      .eq('company_id', row.company_id)
      .select(PROFILE_COLUMNS)
      .single();
    if (error) throw new Error(`Không thể cập nhật hồ sơ cổ đông: ${error.message}`);
    return data;
  }

  row.created_by = payload.created_by || null;
  const { data, error } = await supabase
    .from('shareholder_profiles')
    .insert(row)
    .select(PROFILE_COLUMNS)
    .single();
  if (error) throw new Error(`Không thể tạo hồ sơ cổ đông: ${error.message}`);
  return data;
}

export async function deleteShareholderProfile(id, companyId) {
  assertSupabaseReady();
  const { error } = await supabase
    .from('shareholder_profiles')
    .delete()
    .eq('id', id)
    .eq('company_id', companyId);
  if (error) throw new Error(`Không thể xóa hồ sơ cổ đông: ${error.message}`);
  return true;
}

export async function createShareholderCapitalTx(payload) {
  assertSupabaseReady();
  const txType = String(payload.tx_type || 'CAPITAL_IN');
  const direction =
    txType === 'ADJUSTMENT'
      ? String(payload.direction || 'IN').toUpperCase()
      : getDefaultDirectionForTxType(txType);

  const amount = Math.max(0, Math.round(Number(payload.amount || 0)));
  if (!payload.company_id) throw new Error('Thiếu company_id.');
  if (!payload.shareholder_id) throw new Error('Vui lòng chọn Sếp / Cổ đông.');
  if (amount <= 0) throw new Error('Số tiền phát sinh phải lớn hơn 0.');

  const row = {
    company_id: payload.company_id,
    shareholder_id: payload.shareholder_id,
    tx_date: payload.tx_date,
    tx_type: txType,
    direction,
    amount,
    bank_account_code: payload.bank_account_code ? String(payload.bank_account_code).trim() : null,
    related_partner_name: payload.related_partner_name
      ? String(payload.related_partner_name).trim()
      : null,
    reference_no: payload.reference_no ? String(payload.reference_no).trim() : null,
    note: payload.note ? String(payload.note).trim() : null,
    created_by: payload.created_by || null,
    created_by_name: payload.created_by_name || null,
  };

  const { data, error } = await supabase
    .from('shareholder_capital_txs')
    .insert(row)
    .select(TX_COLUMNS)
    .single();
  if (error) throw new Error(`Không thể lưu phát sinh vốn cổ đông: ${error.message}`);
  return data;
}

export async function deleteShareholderCapitalTx(id, companyId) {
  assertSupabaseReady();
  const { error } = await supabase
    .from('shareholder_capital_txs')
    .delete()
    .eq('id', id)
    .eq('company_id', companyId);
  if (error) throw new Error(`Không thể xóa dòng phát sinh vốn: ${error.message}`);
  return true;
}

export async function upsertSupplierDisbursementAudit(payload) {
  assertSupabaseReady();
  if (!payload.company_id) throw new Error('Thiếu company_id.');
  if (!payload.partner_name) throw new Error('Vui lòng nhập tên Nhà cung cấp.');

  const calc = computeAuditOutsideCash({
    totalBankPaidAndDisbursed: payload.total_bank_paid_and_disbursed,
    totalInvoicedAmount: payload.total_invoiced_amount,
    supplierConfirmedDeposit: payload.supplier_confirmed_deposit,
    cashRefundedToOwner: payload.cash_refunded_to_owner,
    savingsDepositedAmount: payload.savings_deposited_amount,
  });

  const row = {
    company_id: payload.company_id,
    partner_id: payload.partner_id || null,
    partner_code: payload.partner_code ? String(payload.partner_code).trim() : null,
    partner_name: String(payload.partner_name).trim(),
    as_of_date: payload.as_of_date,
    total_bank_paid_and_disbursed: calc.paid,
    total_invoiced_amount: calc.invoiced,
    supplier_confirmed_deposit: calc.deposit,
    cash_refunded_to_owner: calc.refunded,
    savings_deposited_amount: calc.savings,
    unaccounted_outside_cash: calc.unaccountedOutsideCash,
    owner_shareholder_id: payload.owner_shareholder_id || null,
    note: payload.note ? String(payload.note).trim() : null,
    updated_at: new Date().toISOString(),
  };

  if (payload.id) {
    const { data, error } = await supabase
      .from('supplier_disbursement_audits')
      .update(row)
      .eq('id', payload.id)
      .eq('company_id', row.company_id)
      .select(AUDIT_COLUMNS)
      .single();
    if (error) throw new Error(`Không thể cập nhật biên bản truy vết NCC: ${error.message}`);
    return data;
  }

  row.created_by = payload.created_by || null;
  row.created_by_name = payload.created_by_name || null;
  const { data, error } = await supabase
    .from('supplier_disbursement_audits')
    .insert(row)
    .select(AUDIT_COLUMNS)
    .single();
  if (error) throw new Error(`Không thể lưu biên bản truy vết NCC: ${error.message}`);
  return data;
}

export async function deleteSupplierDisbursementAudit(id, companyId) {
  assertSupabaseReady();
  const { error } = await supabase
    .from('supplier_disbursement_audits')
    .delete()
    .eq('id', id)
    .eq('company_id', companyId);
  if (error) throw new Error(`Không thể xóa biên bản truy vết NCC: ${error.message}`);
  return true;
}
