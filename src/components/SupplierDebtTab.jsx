import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { getTodayVN, getCurrentMonthVN, formatDateVN } from '../utils/vnDate';
import CurrencyInput from './CurrencyInput';
import VoucherPreviewModal from './VoucherPreviewModal';
import { Badge, Button, DataTableShell, EmptyState } from './ui/IndustrialUI';
import { normalizeTaxCodeKey } from '../utils/partnerCodeNormalizer';

const formatMoney = (num) => {
  if (num === null || num === undefined || Number.isNaN(Number(num))) return '0 ₫';
  return `${Math.round(Number(num)).toLocaleString('vi-VN')} ₫`;
};

const formatMoneyNum = (num) => Math.round(Number(num || 0)).toLocaleString('vi-VN');

export default function SupplierDebtTab({ partnerBalancesMap, onNotify, openPaySignal = 0 }) {
  const { userProfile } = useAuth();
  const {
    partners = [],
    openingBalances = {},
    allJournalEntries = [],
    systemConfig = {},
    accountingLockDate = '',
    createCashOrBankVoucher,
  } = useData();

  const [viewMode, setViewMode] = useState('LIST'); // LIST | LEDGER_331
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL'); // ALL | HAS_DEBT | PREPAID | SETTLED
  const [selectedSupplierKey, setSelectedSupplierKey] = useState('');

  // Modal Trả nợ NCC (BN / PC -> Nợ 331 / Có 1121|1111)
  const [payModal, setPayModal] = useState(null);
  const [payError, setPayError] = useState('');
  const [isPaying, setIsPaying] = useState(false);

  // Modal in A4 (BBDCCN 331 hoặc UNC/PC vừa lập)
  const [previewDoc, setPreviewDoc] = useState(null);

  const companyBanks = useMemo(() => {
    const rawList =
      systemConfig?.bankingAndCredit?.bankAccounts ||
      systemConfig?.companyLegal?.bankAccounts ||
      [];
    return (Array.isArray(rawList) ? rawList : []).filter((b) => b?.sub_account);
  }, [systemConfig]);

  // Hợp nhất toàn bộ Nhà cung cấp từ partners + openingBalances.partners + phát sinh 331 trong sổ cái
  const supplierRows = useMemo(() => {
    const ledgerRows = Array.isArray(partnerBalancesMap?.rows)
      ? partnerBalancesMap.rows
      : Object.values(partnerBalancesMap || {});

    const supMap = new Map();
    const nameToKey = new Map();
    const normalizeNameKey = (raw) =>
      String(raw || '')
        .trim()
        .replace(/\s+/g, ' ')
        .toLowerCase();
    const resolveKey = ({ tax_code, partner_code, id, name }) => {
      const tk = normalizeTaxCodeKey(tax_code);
      if (tk.length >= 9) return `TAX:${tk}`;
      const pc = String(partner_code || '').trim().toUpperCase();
      if (pc) return `CODE:${pc}`;
      if (id) return `ID:${id}`;
      return `NAME:${normalizeNameKey(name)}`;
    };

    // 1. Nguồn partners có role SUPPLIER / BOTH
    (Array.isArray(partners) ? partners : []).forEach((p) => {
      if (!p) return;
      const pType = String(p.partner_type || '').toUpperCase();
      if (!(pType === 'SUPPLIER' || pType === 'BOTH' || p.is_supplier)) return;
      const displayName = p.partner_name || p.full_name || p.company_name || p.partner_code || 'Nhà cung cấp';
      const key = resolveKey({
        tax_code: p.tax_code,
        partner_code: p.partner_code,
        id: p.id,
        name: displayName,
      });
      supMap.set(key, {
        rowKey: key,
        id: p.id || key,
        partner_code: p.partner_code || p.tax_code || '',
        tax_code: p.tax_code || '',
        displayName,
        phone: p.phone || p.phone_number || '',
        address: p.address || '',
        payment_term_days: Number(p.payment_term_days || 15),
        fallbackOpen331: Number(p.opening_credit_331 || 0),
      });
      const nk = normalizeNameKey(displayName);
      if (nk && !nameToKey.has(nk)) nameToKey.set(nk, key);
    });

    // 2. Nguồn openingBalances.partners (SUPPLIER / TK 331) — khử trùng cả theo MST/mã lẫn tên chuẩn hóa
    (Array.isArray(openingBalances?.partners) ? openingBalances.partners : []).forEach((row) => {
      if (!row) return;
      const pType = String(row.partner_type || row.role || '').trim().toUpperCase();
      const acc = String(row.account_code || '').trim();
      if (!(pType === 'SUPPLIER' || pType === 'BOTH' || acc.startsWith('331'))) return;
      const displayName = row.partner_name || row.name || row.tax_code || 'Nhà cung cấp';
      const key = resolveKey({
        tax_code: row.tax_code,
        partner_code: row.partner_code || row.partner_id,
        id: row.id,
        name: displayName,
      });
      const nk = normalizeNameKey(displayName);
      const existingKey = supMap.has(key) ? key : (nk && nameToKey.get(nk)) || null;
      const openNet = Number(row.opening_credit || 0) - Number(row.opening_debit || 0);
      if (existingKey) {
        const cur = supMap.get(existingKey);
        if (cur && cur.fallbackOpen331 === 0 && openNet !== 0) {
          cur.fallbackOpen331 = openNet;
        }
        return;
      }
      supMap.set(key, {
        rowKey: key,
        id: row.partner_id || row.id || key,
        partner_code: row.partner_code || row.tax_code || row.partner_id || '',
        tax_code: row.tax_code || '',
        displayName,
        phone: '',
        address: '',
        payment_term_days: 15,
        fallbackOpen331: openNet,
      });
      if (nk && !nameToKey.has(nk)) nameToKey.set(nk, key);
    });

    // 3. Nguồn ledgerRows có phát sinh hoặc số dư 331 — khử trùng cả theo MST/mã lẫn tên chuẩn hóa
    ledgerRows.forEach((r) => {
      if (!r) return;
      const hasAp =
        Number(r.ap_open_debit || 0) !== 0 ||
        Number(r.ap_open_credit || 0) !== 0 ||
        Number(r.ap_period_debit || 0) !== 0 ||
        Number(r.ap_period_credit || 0) !== 0;
      const role = String(r.role || '').toUpperCase();
      if (!hasAp && role !== 'SUPPLIER' && role !== 'BOTH') return;
      const displayName = r.name || r.partner_code || 'Nhà cung cấp';
      const key = resolveKey({
        tax_code: r.tax_code,
        partner_code: r.partner_code,
        id: r.partner_id,
        name: displayName,
      });
      const nk = normalizeNameKey(displayName);
      if (supMap.has(key) || (nk && nameToKey.has(nk))) return;
      supMap.set(key, {
        rowKey: key,
        id: r.partner_id || key,
        partner_code: r.partner_code || r.tax_code || '',
        tax_code: r.tax_code || '',
        displayName,
        phone: '',
        address: '',
        payment_term_days: 15,
        fallbackOpen331: 0,
      });
      if (nk && !nameToKey.has(nk)) nameToKey.set(nk, key);
    });

    return Array.from(supMap.values())
      .map((sup) => {
        const supTax = normalizeTaxCodeKey(sup.tax_code);
        const supCode = String(sup.partner_code || '').trim().toUpperCase();
        const supName = String(sup.displayName || '').trim().toLowerCase();

        const matched = ledgerRows.find((r) => {
          const rTax = normalizeTaxCodeKey(r.tax_code);
          if (supTax.length >= 9 && rTax.length >= 9 && rTax === supTax) return true;
          if (supCode && String(r.partner_code || '').trim().toUpperCase() === supCode) return true;
          if (String(r.partner_id || '') === String(sup.id || '')) return true;
          if (supName && String(r.name || '').trim().toLowerCase() === supName) return true;
          return false;
        });

        const hasLedger = Boolean(
          matched &&
            (matched.ap_open_debit ||
              matched.ap_open_credit ||
              matched.ap_period_debit ||
              matched.ap_period_credit)
        );
        const openCredit = hasLedger
          ? Number(matched.ap_open_credit || 0) - Number(matched.ap_open_debit || 0)
          : Number(sup.fallbackOpen331 || 0);
        const periodCredit = hasLedger ? Number(matched.ap_period_credit || 0) : 0;
        const periodDebit = hasLedger ? Number(matched.ap_period_debit || 0) : 0;
        const closeNetCredit = hasLedger
          ? Number(matched.ap_close_credit || 0) - Number(matched.ap_close_debit || 0)
          : openCredit + periodCredit - periodDebit;
        const payable331 = closeNetCredit > 0 ? closeNetCredit : 0;
        const prepaid331 = closeNetCredit < 0 ? Math.abs(closeNetCredit) : 0;

        let statusCode = 'SETTLED';
        let statusLabel = 'Đã tất toán';
        let statusTone = 'neutral';
        if (payable331 > 0) {
          statusCode = 'HAS_DEBT';
          statusLabel = 'Còn phải trả';
          statusTone = 'fuel';
        } else if (prepaid331 > 0) {
          statusCode = 'PREPAID';
          statusLabel = 'Đã ứng trước';
          statusTone = 'ok';
        }

        return {
          ...sup,
          openCredit,
          periodCredit,
          periodDebit,
          closeNetCredit,
          payable331,
          prepaid331,
          statusCode,
          statusLabel,
          statusTone,
        };
      })
      .sort((a, b) => b.payable331 - a.payable331 || a.displayName.localeCompare(b.displayName));
  }, [partners, openingBalances, partnerBalancesMap]);

  const kpi = useMemo(() => {
    const totalPayable = supplierRows.reduce((s, r) => s + r.payable331, 0);
    const totalPrepaid = supplierRows.reduce((s, r) => s + r.prepaid331, 0);
    const withDebtCount = supplierRows.filter((r) => r.payable331 > 0).length;
    return {
      totalPayable,
      totalPrepaid,
      withDebtCount,
      totalCount: supplierRows.length,
    };
  }, [supplierRows]);

  const filteredSuppliers = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return supplierRows.filter((r) => {
      if (statusFilter !== 'ALL' && r.statusCode !== statusFilter) return false;
      if (q) {
        const hay = [r.displayName, r.partner_code, r.tax_code, r.phone]
          .map((v) => String(v || '').toLowerCase())
          .join(' ');
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [supplierRows, searchTerm, statusFilter]);

  const activeSupplier = useMemo(() => {
    if (selectedSupplierKey) {
      const found = supplierRows.find((r) => r.rowKey === selectedSupplierKey);
      if (found) return found;
    }
    return supplierRows[0] || null;
  }, [supplierRows, selectedSupplierKey]);

  // Sổ chi tiết TK 331 của NCC đang chọn
  const activeSupplierLedger = useMemo(() => {
    if (!activeSupplier) return [];
    const supTax = normalizeTaxCodeKey(activeSupplier.tax_code);
    const supCode = String(activeSupplier.partner_code || '').trim().toUpperCase();
    const supName = String(activeSupplier.displayName || '').trim().toLowerCase();

    const matchedEntries = (Array.isArray(allJournalEntries) ? allJournalEntries : [])
      .filter((e) => {
        if (!e || e.is_cancelled) return false;
        if (String(e.doc_status || 'POSTED').toUpperCase() !== 'POSTED') return false;
        const is331 =
          String(e.debit_account || '').startsWith('331') ||
          String(e.credit_account || '').startsWith('331');
        if (!is331) return false;
        const eTax = normalizeTaxCodeKey(e.partner_tax_code || e.tax_code || '');
        if (supTax.length >= 9 && eTax.length >= 9 && eTax === supTax) return true;
        const ePid = String(e.partner_id || e.supplier_id || '').trim().toUpperCase();
        if (supCode && ePid && ePid === supCode) return true;
        if (String(activeSupplier.id || '') && ePid === String(activeSupplier.id).toUpperCase()) return true;
        const eName = String(e.partner_name || '').trim().toLowerCase();
        if (supName && eName && eName === supName) return true;
        return false;
      })
      .sort((a, b) => String(a.entry_date || '').localeCompare(String(b.entry_date || '')));

    let runningCredit = Number(activeSupplier.openCredit || 0);
    return matchedEntries.map((e) => {
      const isDebit = String(e.debit_account || '').startsWith('331');
      const drAmt = isDebit ? Number(e.amount || 0) : 0;
      const crAmt = !isDebit ? Number(e.amount || 0) : 0;
      runningCredit = runningCredit + crAmt - drAmt;
      return {
        id: e.id,
        date: e.entry_date,
        voucher_no: e.voucher_no || '-',
        description: e.description || '',
        contra: isDebit ? e.credit_account : e.debit_account,
        drAmt,
        crAmt,
        runningCredit,
      };
    });
  }, [activeSupplier, allJournalEntries]);

  const openPayModal = (sup) => {
    const defaultBank = companyBanks[0]?.sub_account || '1121';
    setPayError('');
    setPayModal({
      partner_id: sup?.tax_code || sup?.partner_code || sup?.id || '',
      partner_name: sup?.displayName || '',
      partner_tax_code: sup?.tax_code || '',
      voucher_type: 'BN',
      voucher_date: getTodayVN(),
      credit_account: defaultBank,
      amount: Math.max(0, Number(sup?.payable331 || 0)),
      reason: `Thanh toán công nợ Nhà cung cấp ${sup?.displayName || ''}`,
    });
  };

  const handleConfirmPay = async (e) => {
    e.preventDefault();
    setPayError('');
    if (!payModal || typeof createCashOrBankVoucher !== 'function') return;
    const amt = Math.round(Number(payModal.amount || 0));
    if (amt <= 0) {
      setPayError('Số tiền thanh toán phải lớn hơn 0.');
      return;
    }
    if (accountingLockDate && payModal.voucher_date <= accountingLockDate) {
      setPayError(`Kỳ kế toán đến ngày ${accountingLockDate} đã khóa sổ.`);
      return;
    }
    setIsPaying(true);
    try {
      const isCash = payModal.voucher_type === 'PC' || String(payModal.credit_account || '').startsWith('1111');
      const res = await createCashOrBankVoucher(
        {
          voucher_type: isCash ? 'PC' : 'BN',
          voucher_date: payModal.voucher_date,
          partner_id: payModal.partner_id,
          partner_name: payModal.partner_name,
          partner_tax_code: payModal.partner_tax_code,
          debit_account: '331',
          credit_account: payModal.credit_account,
          amount: amt,
          reason: payModal.reason,
          station_id: 'VP',
          attached_docs_note: 'Thanh toán công nợ Nhà cung cấp (TK 331)',
        },
        userProfile
      );
      if (!res?.success) {
        setPayError(res?.error || 'Không thể lập chứng từ thanh toán NCC.');
        return;
      }
      setPayModal(null);
      onNotify?.('ok', `Đã lập ${res.voucher_no} thanh toán ${formatMoneyNum(amt)} ₫ cho ${payModal.partner_name}.`);
      if (res.voucher) setPreviewDoc({ voucherData: res.voucher });
    } finally {
      setIsPaying(false);
    }
  };

  const openPrintBBDCCN331 = (sup) => {
    if (!sup) return;
    const curMonth = getCurrentMonthVN();
    const [yr, mo] = curMonth.split('-');
    setPreviewDoc({
      voucherData: {
        voucher_no: `BBDCCN-331-${curMonth.replace('-', '')}`,
        voucher_type: 'BBDCCN',
        voucher_date: getTodayVN(),
        account_code: '331',
        period_label: `Tháng ${mo}/${yr}`,
        partner_name: sup.displayName,
        partner_tax_code: sup.tax_code,
        opening_balance: sup.openCredit,
        period_increase: sup.periodCredit,
        period_decrease: sup.periodDebit,
        amount: Math.max(0, sup.closeNetCredit),
        reason: `Hai bên thống nhất đối chiếu công nợ phải trả Nhà cung cấp (TK 331) kỳ ${mo}/${yr} theo hóa đơn mua hàng & chứng từ thanh toán đã ghi sổ.`,
      },
    });
  };

  useEffect(() => {
    if (openPaySignal > 0 && supplierRows.length > 0) {
      openPayModal(activeSupplier || supplierRows[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openPaySignal]);

  return (
    <div className="space-y-[20px]">
      {/* 4 Thẻ KPI Công nợ NCC (331) đồng bộ 100% khung lưới với Công nợ KH (131) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-[16px]">
        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
            Tổng phải trả NCC (331 Có)
          </span>
          <div className="erp-kpi-value truncate">{formatMoney(kpi.totalPayable)}</div>
          <span className="text-[11px] leading-4 text-[var(--mute)]">
            Số dư công nợ 331 đã ghi sổ + đầu kỳ
          </span>
        </div>

        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
            Trả trước cho NCC (331 Nợ)
          </span>
          <div className="erp-kpi-value truncate">{formatMoney(kpi.totalPrepaid)}</div>
          <span className="text-[11px] leading-4 text-[var(--mute)]">
            Khoản ứng trước tiền hàng cho đầu mối
          </span>
        </div>

        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
            NCC đang có công nợ
          </span>
          <div className="erp-kpi-value">{kpi.withDebtCount}</div>
          <span className="text-[11px] leading-4 text-[var(--mute)]">
            Nhà cung cấp còn số dư phải thanh toán
          </span>
        </div>

        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="text-[11px] font-semibold leading-4 text-[var(--mute)]">
            Tổng NCC theo dõi
          </span>
          <div className="erp-kpi-value">{kpi.totalCount}</div>
          <span className="text-[11px] leading-4 text-[var(--mute)]">
            Hợp nhất từ Danh bạ & Số dư đầu kỳ 331
          </span>
        </div>
      </div>

      {viewMode === 'LIST' ? (
        <DataTableShell>
          <div className="px-3 py-2.5 border-b border-[var(--line)] bg-[var(--surface)] flex flex-col md:flex-row md:items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full md:w-[280px]">
                <i
                  className="ph ph-magnifying-glass text-[16px] leading-none text-[var(--mute)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Tìm mã NCC, tên công ty, MST..."
                  aria-label="Tìm công nợ nhà cung cấp"
                  className="erp-input erp-input-search w-full !pl-9"
                />
              </div>
              <div className="inline-flex items-center gap-1 p-0.5 bg-[var(--surface-muted)] border border-[var(--line)] rounded-[var(--radius-md)]">
                <button
                  type="button"
                  onClick={() => setViewMode('LIST')}
                  className="px-2.5 py-1 rounded-[var(--radius-sm)] text-[12px] font-semibold bg-[var(--surface)] text-[var(--teal)] shadow-xs cursor-pointer"
                >
                  Bảng công nợ ({supplierRows.length})
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('LEDGER_331')}
                  className="px-2.5 py-1 rounded-[var(--radius-sm)] text-[12px] font-semibold text-[var(--ink-2)] hover:text-[var(--ink)] cursor-pointer"
                >
                  Sổ chi tiết 331
                </button>
              </div>
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Lọc trạng thái công nợ NCC"
              className="erp-input cursor-pointer"
            >
              <option value="ALL">Tất cả trạng thái</option>
              <option value="HAS_DEBT">Còn phải trả (Có 331)</option>
              <option value="PREPAID">Đã ứng trước (Nợ 331)</option>
              <option value="SETTLED">Đã tất toán (0 đ)</option>
            </select>
          </div>

          <table className="erp-table">
            <thead>
              <tr>
                <th>Nhà cung cấp (Mã = MST)</th>
                <th className="num">Dư đầu kỳ 331</th>
                <th className="num">PS Có (Mua thêm)</th>
                <th className="num">PS Nợ (Đã trả)</th>
                <th className="num">Dư cuối kỳ 331</th>
                <th>Trạng thái</th>
                <th className="text-right">Hành động</th>
              </tr>
            </thead>
            <tbody>
              {filteredSuppliers.length === 0 ? (
                <tr>
                  <td colSpan={7} className="!p-0">
                    <EmptyState
                      icon="ph-buildings"
                      title="Chưa có dữ liệu công nợ Nhà cung cấp"
                      description="Thêm Nhà cung cấp tại Danh bạ Khách hàng & NCC hoặc nhập Số dư công nợ 331 đầu kỳ tại Kế toán Tổng hợp."
                    />
                  </td>
                </tr>
              ) : (
                filteredSuppliers.map((sup) => (
                  <tr key={sup.rowKey}>
                    <td>
                      <div className="font-semibold text-[var(--ink)]">{sup.displayName}</div>
                      <div className="erp-mono text-[11px] text-[var(--mute)]">
                        {sup.tax_code || sup.partner_code || '—'}
                      </div>
                    </td>
                    <td className="num erp-mono whitespace-nowrap">{formatMoney(sup.openCredit)}</td>
                    <td className="num erp-mono whitespace-nowrap">{formatMoney(sup.periodCredit)}</td>
                    <td className="num erp-mono whitespace-nowrap">{formatMoney(sup.periodDebit)}</td>
                    <td className="num erp-mono font-semibold text-[var(--ink)] whitespace-nowrap">
                      {sup.payable331 > 0
                        ? formatMoney(sup.payable331)
                        : sup.prepaid331 > 0
                        ? `-${formatMoney(sup.prepaid331)}`
                        : '0 ₫'}
                    </td>
                    <td className="whitespace-nowrap">
                      <Badge tone={sup.statusTone} variant="soft">
                        {sup.statusLabel}
                      </Badge>
                    </td>
                    <td className="text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => openPayModal(sup)}
                        >
                          Trả nợ
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setSelectedSupplierKey(sup.rowKey);
                            setViewMode('LEDGER_331');
                          }}
                        >
                          Sổ 331
                        </Button>
                        <button
                          type="button"
                          onClick={() => openPrintBBDCCN331(sup)}
                          title="In Biên bản Đối chiếu Công nợ 331 khổ A4"
                          className="w-7 h-7 inline-flex items-center justify-center rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--teal)] hover:bg-[var(--teal-soft)] cursor-pointer"
                        >
                          <i className="ph ph-printer text-[16px] leading-none" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </DataTableShell>
      ) : (
        <DataTableShell>
          <div className="px-3 py-2.5 border-b border-[var(--line)] bg-[var(--surface)] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1 p-0.5 bg-[var(--surface-muted)] border border-[var(--line)] rounded-[var(--radius-md)]">
                <button
                  type="button"
                  onClick={() => setViewMode('LIST')}
                  className="px-2.5 py-1 rounded-[var(--radius-sm)] text-[12px] font-semibold text-[var(--ink-2)] hover:text-[var(--ink)] cursor-pointer"
                >
                  Bảng công nợ ({supplierRows.length})
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('LEDGER_331')}
                  className="px-2.5 py-1 rounded-[var(--radius-sm)] text-[12px] font-semibold bg-[var(--surface)] text-[var(--teal)] shadow-xs cursor-pointer"
                >
                  Sổ chi tiết 331
                </button>
              </div>
              <select
                value={activeSupplier?.rowKey || ''}
                onChange={(e) => setSelectedSupplierKey(e.target.value)}
                aria-label="Chọn nhà cung cấp xem sổ chi tiết 331"
                className="erp-input min-w-[260px] font-semibold"
              >
                {supplierRows.map((s) => (
                  <option key={s.rowKey} value={s.rowKey}>
                    {s.tax_code || s.partner_code || 'NCC'} — {s.displayName}
                  </option>
                ))}
              </select>
            </div>
            {activeSupplier && (
              <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" icon="ph-printer" onClick={() => openPrintBBDCCN331(activeSupplier)}>
                  In đối chiếu A4
                </Button>
                <Button variant="primary" size="sm" icon="ph-paper-plane-tilt" onClick={() => openPayModal(activeSupplier)}>
                  Trả nợ NCC này
                </Button>
              </div>
            )}
          </div>

          {activeSupplier && (
            <div className="px-4 py-2.5 bg-[var(--surface-muted)] border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-3 text-[12px]">
              <div>
                MST / Mã NCC: <span className="erp-mono font-semibold text-[var(--ink)]">{activeSupplier.tax_code || activeSupplier.partner_code || '—'}</span>
              </div>
              <div className="flex flex-wrap items-center gap-4 erp-mono">
                <span>Đầu kỳ Có 331: <strong>{formatMoney(activeSupplier.openCredit)}</strong></span>
                <span>PS Có: <strong>{formatMoney(activeSupplier.periodCredit)}</strong></span>
                <span>PS Nợ: <strong>{formatMoney(activeSupplier.periodDebit)}</strong></span>
                <span>Cuối kỳ: <strong className="text-[var(--teal)]">{formatMoney(activeSupplier.closeNetCredit)}</strong></span>
              </div>
            </div>
          )}

          <table className="erp-table">
            <thead>
              <tr>
                <th>Ngày CT</th>
                <th>Số chứng từ</th>
                <th>Diễn giải nghiệp vụ</th>
                <th>TK đối ứng</th>
                <th className="num">PS Nợ 331 (Trả)</th>
                <th className="num">PS Có 331 (Mua)</th>
                <th className="num">Số dư Có 331</th>
              </tr>
            </thead>
            <tbody>
              {activeSupplierLedger.length === 0 ? (
                <tr>
                  <td colSpan={7} className="text-center py-8 text-[13px] text-[var(--mute)]">
                    Chưa có chứng từ phát sinh TK 331 trong kỳ cho Nhà cung cấp này (số dư hiện tại lấy từ Số dư đầu kỳ).
                  </td>
                </tr>
              ) : (
                activeSupplierLedger.map((row) => (
                  <tr key={row.id}>
                    <td className="erp-mono whitespace-nowrap">{formatDateVN(row.date)}</td>
                    <td className="erp-mono font-semibold whitespace-nowrap">{row.voucher_no}</td>
                    <td>{row.description}</td>
                    <td className="erp-mono">{row.contra}</td>
                    <td className="num erp-mono">{row.drAmt > 0 ? formatMoney(row.drAmt) : '—'}</td>
                    <td className="num erp-mono">{row.crAmt > 0 ? formatMoney(row.crAmt) : '—'}</td>
                    <td className="num erp-mono font-semibold">{formatMoney(row.runningCredit)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </DataTableShell>
      )}

      {/* Modal Thanh toán công nợ NCC (UNC / Phiếu Chi -> Nợ 331 / Có 1121|1111) */}
      {payModal && (
        <div className="fixed inset-0 z-50 bg-[#12232B]/40 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-lg w-full border border-[var(--line)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <div>
                <h3 className="erp-card-title">Thanh toán công nợ Nhà cung cấp (TK 331)</h3>
                <p className="erp-caption">Tự động ghi sổ Nợ 331 / Có 1121 hoặc 1111 lên Supabase</p>
              </div>
              <button
                type="button"
                disabled={isPaying}
                onClick={() => setPayModal(null)}
                className="w-8 h-8 flex items-center justify-center text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" />
              </button>
            </div>
            <form onSubmit={handleConfirmPay} className="p-4 space-y-3">
              {payError && (
                <div className="p-2.5 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)] text-[13px] text-[var(--flame)]">
                  {payError}
                </div>
              )}

              <div className="space-y-1">
                <label className="block erp-label">Nhà cung cấp nhận thanh toán *</label>
                <select
                  value={payModal.partner_id}
                  onChange={(e) => {
                    const picked = supplierRows.find(
                      (s) => (s.tax_code || s.partner_code || s.id) === e.target.value
                    );
                    if (picked) {
                      setPayModal((prev) => ({
                        ...prev,
                        partner_id: picked.tax_code || picked.partner_code || picked.id,
                        partner_name: picked.displayName,
                        partner_tax_code: picked.tax_code || '',
                        amount: Math.max(0, Number(picked.payable331 || 0)),
                        reason: `Thanh toán công nợ Nhà cung cấp ${picked.displayName}`,
                      }));
                    }
                  }}
                  className="erp-input w-full font-semibold"
                >
                  {supplierRows.map((s) => {
                    const val = s.tax_code || s.partner_code || s.id;
                    return (
                      <option key={s.rowKey} value={val}>
                        {s.tax_code || s.partner_code || 'NCC'} — {s.displayName} (Dư: {formatMoneyNum(s.payable331)} ₫)
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block erp-label">Hình thức chi trả *</label>
                  <select
                    value={payModal.voucher_type}
                    onChange={(e) => {
                      const nextType = e.target.value;
                      setPayModal((prev) => ({
                        ...prev,
                        voucher_type: nextType,
                        credit_account: nextType === 'PC' ? '1111-VP' : (companyBanks[0]?.sub_account || '1121'),
                      }));
                    }}
                    className="erp-input w-full"
                  >
                    <option value="BN">Chuyển khoản ngân hàng (UNC - 1121)</option>
                    <option value="PC">Chi tiền mặt quỹ VP (Phiếu chi - 1111)</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="block erp-label">Ngày chứng từ *</label>
                  <input
                    type="date"
                    required
                    value={payModal.voucher_date}
                    onChange={(e) => setPayModal({ ...payModal, voucher_date: e.target.value })}
                    className="erp-input w-full erp-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block erp-label">Tài khoản chi (Có) *</label>
                  {payModal.voucher_type === 'PC' ? (
                    <input
                      type="text"
                      value={payModal.credit_account}
                      onChange={(e) => setPayModal({ ...payModal, credit_account: e.target.value.toUpperCase() })}
                      className="erp-input w-full erp-mono"
                    />
                  ) : (
                    <select
                      value={payModal.credit_account}
                      onChange={(e) => setPayModal({ ...payModal, credit_account: e.target.value })}
                      className="erp-input w-full erp-mono"
                    >
                      {companyBanks.length === 0 ? (
                        <option value="1121">1121 — Tiền gửi ngân hàng</option>
                      ) : (
                        companyBanks.map((b) => (
                          <option key={b.id || b.sub_account} value={b.sub_account}>
                            {b.sub_account} — {b.bank_name || b.short_name || b.account_number}
                          </option>
                        ))
                      )}
                    </select>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="block erp-label">Số tiền thanh toán (VNĐ) *</label>
                  <CurrencyInput
                    value={payModal.amount}
                    onChange={(val) => setPayModal({ ...payModal, amount: val })}
                    className="erp-input w-full erp-mono font-semibold"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="block erp-label">Nội dung thanh toán</label>
                <input
                  type="text"
                  value={payModal.reason}
                  onChange={(e) => setPayModal({ ...payModal, reason: e.target.value })}
                  className="erp-input w-full"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-[var(--line)]">
                <Button variant="secondary" size="md" type="button" disabled={isPaying} onClick={() => setPayModal(null)}>
                  Hủy
                </Button>
                <Button variant="primary" size="md" type="submit" disabled={isPaying}>
                  {isPaying ? 'Đang ghi sổ...' : 'Xác nhận & Ghi sổ 331'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {previewDoc && (
        <VoucherPreviewModal
          isOpen={Boolean(previewDoc)}
          onClose={() => setPreviewDoc(null)}
          voucherData={previewDoc.voucherData}
        />
      )}
    </div>
  );
}
