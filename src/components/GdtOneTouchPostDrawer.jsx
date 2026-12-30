import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import {
  postPurchaseFromGdt,
  postSalesFromGdt,
  getTctStatusMeta,
  isTctStatusBlocked,
} from '../services/gdtInvoiceService';
import {
  fetchStationInvoiceSerials,
  resolveStationByInvoiceSerial,
  buildValidatedStationSplits,
} from '../services/stationAllocationService';
import PrivateAttachmentPreview from './PrivateAttachmentPreview';
import SearchableSelect from './SearchableSelect';
import { getEffectiveChartOfAccounts, getCompanyPaymentAccounts } from '../utils/tt99CustomAccounts';
import { matchFuelItem, resolveInvoiceItemDisplayName } from '../utils/fuelMatcher';
import { buildDescriptiveVoucherNarration, findContractB2BCustomer } from '../utils/gdtAutoClassifyEngine';

const VAT_GROUPS = [
  {
    id: 1,
    title: 'Nhóm 1 — Đủ điều kiện khấu trừ (SXKD chịu thuế)',
    short: 'Khấu trừ 1331 — Lên 01/GTGT',
    deduct1331: true,
    on01Gtgt: true,
  },
  {
    id: 2,
    title: 'Nhóm 2 — Không đủ ĐK khấu trừ GTGT',
    short: 'KHÔNG treo 1331 (gộp VAT vào giá gốc/chi phí) — Lên 01/GTGT mục không KT',
    deduct1331: false,
    on01Gtgt: true,
  },
  {
    id: 3,
    title: 'Nhóm 3 — Dùng chung chịu thuế & không chịu thuế',
    short: 'Treo 1331 phân bổ tỷ lệ — Lên 01/GTGT',
    deduct1331: true,
    on01Gtgt: true,
  },
  {
    id: 4,
    title: 'Nhóm 4 — Dự án đầu tư đủ ĐK khấu trừ',
    short: 'Khấu trừ 1331 dự án — Lên 01/GTGT',
    deduct1331: true,
    on01Gtgt: true,
  },
  {
    id: 5,
    title: 'Nhóm 5 — Không kê khai 01/GTGT',
    short: 'KHÔNG treo 1331 (gộp VAT vào chi phí) — LOẠI khỏi tờ khai 01/GTGT',
    deduct1331: false,
    on01Gtgt: false,
  },
];

const fmtVnd = (n) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')} ₫`;

/**
 * GdtOneTouchPostDrawer — Hạch toán 1-chạm kiểu MISA (3 tab con: Chứng từ | Nhập/Xuất kho | Hóa đơn & Thuế)
 * Điền sẵn 95% dữ liệu từ `public.gdt_invoices`, tự xem trước định khoản Nợ/Có đúng chuẩn TT99 & Nhóm thuế 1–5.
 */
export default function GdtOneTouchPostDrawer({ invoice, onClose, onSuccess }) {
  const { userProfile } = useAuth();
  const {
    stations = [],
    partners = [],
    creditCustomers = [],
    tankBaremTables = [],
    openingBalances = null,
    systemConfig = {},
    quickCreatePartner,
    refreshAccountingPeriod,
    refreshStationInfrastructure,
  } = useData();
  const lastInitInvoiceIdRef = useRef(null);

  const isInbound = invoice?.direction !== 'OUTBOUND';
  const isRetailOutbound = !isInbound && !String(invoice?.buyer_tax_code || '').trim();
  const matchedContractB2B = useMemo(() => {
    if (isInbound || isRetailOutbound) return null;
    return findContractB2BCustomer({
      buyerTax: invoice?.buyer_tax_code,
      b2bCustomers: creditCustomers,
    });
  }, [isInbound, isRetailOutbound, invoice?.buyer_tax_code, creditCustomers]);
  const isWalkinInvoiceOutbound = !isInbound && !isRetailOutbound && !matchedContractB2B;
  const [poolToRetail, setPoolToRetail] = useState(() => !isInbound && !matchedContractB2B);
  const tctMeta = getTctStatusMeta(invoice?.tct_status);
  const blockedByTct = isTctStatusBlocked(invoice?.tct_status);

  // Tự nhận diện hóa đơn xăng dầu (dù BVMT gộp sẵn = 0), lãi vay (635), trả trước/CCDC (242) hoặc TSCĐ (211/213)
  const isFuelPurchaseInvoice = useMemo(() => {
    if (!isInbound || !invoice) return false;
    if (Number(invoice.env_tax_amount || 0) > 0) return true;
    const items = Array.isArray(invoice.items) ? invoice.items : [];
    return items.some((it) => {
      const c = String(it?.code || it?.item_code || '').trim();
      const n = String(it?.name || it?.item_name || '').trim();
      return (c && matchFuelItem(c).is_fuel) || (n && matchFuelItem(n).is_fuel);
    });
  }, [isInbound, invoice]);

  const isBankInterestInvoice = useMemo(() => {
    if (!isInbound || !invoice) return false;
    const seller = String(invoice.seller_name || '').toLowerCase();
    const itemText = (Array.isArray(invoice.items) ? invoice.items : [])
      .map((it) => `${it?.name || ''} ${it?.lineName || ''}`)
      .join(' ')
      .toLowerCase();
    const fullText = `${seller} ${itemText}`;
    return /tiền lãi|lãi vay|lãi tiền vay|interest|lãi quá hạn|lãi tín dụng/i.test(fullText);
  }, [isInbound, invoice]);

  const [subTab, setSubTab] = useState('VOUCHER'); // 'VOUCHER' | 'STOCK' | 'TAX'
  const [postingMode, setPostingMode] = useState(() =>
    isFuelPurchaseInvoice ? 'INVENTORY_STOCK' : isInbound ? 'SERVICE_EXPENSE' : 'SALES_B2B'
  );
  const [stationId, setStationId] = useState(() =>
    isBankInterestInvoice ? '' : invoice?.station_id || stations?.[0]?.id || ''
  );
  const [partnerId, setPartnerId] = useState('');
  const [debitAccount, setDebitAccount] = useState(() =>
    isInbound
      ? isFuelPurchaseInvoice
        ? '1561'
        : isBankInterestInvoice
        ? '635'
        : '6427'
      : '131'
  );
  const [creditAccount, setCreditAccount] = useState(() => (isInbound ? '331' : '5111'));
  const [assetKind, setAssetKind] = useState('ASSET'); // 'ASSET' (211) | 'TOOL' (242)
  const [usefulMonths, setUsefulMonths] = useState(60);
  const [description, setDescription] = useState('');

  // Danh sách tiểu khoản doanh nghiệp tự mở (TT99) & TK ngân hàng / két sắt thực tế của công ty
  const customInboundDebitOptions = useMemo(() => {
    const baseSet = new Set([
      '1561', '1562', '153', '152',
      '635', '6351',
      '641', '6417', '6418',
      '642', '6421', '6427', '6428',
      '211', '213', '242', '811',
    ]);
    return getEffectiveChartOfAccounts(systemConfig, stations, openingBalances)
      .filter((a) => {
        const code = String(a?.code || '').trim();
        if (!code || baseSet.has(code)) return false;
        return /^(15|21|24|63|64|81)/.test(code) && a.is_custom;
      })
      .map((a) => ({ code: a.code, name: a.name }));
  }, [systemConfig, stations, openingBalances]);

  const paymentAccountGroups = useMemo(
    () => getCompanyPaymentAccounts(systemConfig, stations, openingBalances),
    [systemConfig, stations, openingBalances]
  );

  // Tự nhận diện Trạm theo Ký hiệu hóa đơn (OUTBOUND) + Phân bổ xe ghép 2 trạm (INBOUND 1561 / 1562)
  const [serialAutoHint, setSerialAutoHint] = useState(null); // { matched, stationCode, serial, hasRules }
  const [splitAcrossStations, setSplitAcrossStations] = useState(false);
  const [stationSplitRows, setStationSplitRows] = useState([]);

  const invoiceFuelLiters = useMemo(() => {
    const items = Array.isArray(invoice?.items) ? invoice.items : [];
    return items.reduce((s, it) => s + Number(it?.quantity || 0), 0);
  }, [invoice?.items]);

  const canSplitStations =
    isInbound &&
    stations.length >= 2 &&
    (debitAccount === '1561' || debitAccount === '1562' || postingMode === 'INVENTORY_STOCK');

  useEffect(() => {
    let cancelled = false;
    if (!invoice || isInbound || !userProfile?.company_id) {
      setSerialAutoHint(null);
      return undefined;
    }
    fetchStationInvoiceSerials({ companyId: userProfile.company_id }).then((res) => {
      if (cancelled) return;
      const rules = Array.isArray(res?.data) ? res.data : [];
      if (rules.length === 0) {
        setSerialAutoHint(null);
        return;
      }
      const serial = invoice.invoice_series || invoice.invoice_serial || '';
      const m = resolveStationByInvoiceSerial(serial, rules, stations);
      setSerialAutoHint({ matched: m.matched, stationCode: m.stationCode, serial, hasRules: true });
      if (m.matched && m.stationId) {
        setStationId(m.stationId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [invoice, isInbound, userProfile?.company_id, stations]);

  // Tab 2: Nhập bồn (INBOUND) / Xuất kho giá vốn (OUTBOUND)
  const [tankAllocations, setTankAllocations] = useState([]);
  const [postCogs, setPostCogs] = useState(false);
  const [cogsAmount, setCogsAmount] = useState(0);

  // Tab 3: Nhóm thuế 1-5 & TNDN B4
  const [vatGroup, setVatGroup] = useState(() => Number(invoice?.vat_group || 1));
  const [isCitDeductible, setIsCitDeductible] = useState(() => invoice?.is_cit_deductible !== false);
  const [taxExclusionReason, setTaxExclusionReason] = useState(() => invoice?.tax_exclusion_reason || '');

  const [creatingPartner, setCreatingPartner] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Tự khớp đối tác theo MST (hoặc gom vào KHACH_LE cho khách lẻ / khách vãng lai chưa có HĐ B2B) CHỈ 1 lần khi mở hóa đơn mới (không reset khi nền reload)
  useEffect(() => {
    if (!invoice?.id) return;
    if (lastInitInvoiceIdRef.current === invoice.id) return;
    lastInitInvoiceIdRef.current = invoice.id;
    const defaultPool = !isInbound && (isRetailOutbound || isWalkinInvoiceOutbound);
    setPoolToRetail(defaultPool);

    const targetTax = String(isInbound ? invoice.seller_tax_code : invoice.buyer_tax_code || '').trim();
    const retailPartner = (partners || []).find(
      (p) => String(p.partner_code || '').trim().toUpperCase() === 'KHACH_LE'
    );
    const matched = (partners || []).find((p) => {
      if (targetTax && String(p.tax_code || '').trim() === targetTax) return true;
      return false;
    });
    setPartnerId(defaultPool ? retailPartner?.id || '' : matched?.id || '');
    setDescription(buildDescriptiveVoucherNarration(invoice, isInbound ? 'INBOUND' : 'OUTBOUND'));
  }, [invoice, partners, isInbound, isRetailOutbound, isWalkinInvoiceOutbound]);

  // Đồng bộ TK mặc định khi đổi chế độ hạch toán mua vào (ưu tiên giữ 635 cho hóa đơn lãi vay NH)
  useEffect(() => {
    if (!isInbound) return;
    if (postingMode === 'INVENTORY_STOCK') setDebitAccount('1561');
    else if (postingMode === 'SERVICE_EXPENSE') {
      setDebitAccount((prev) => {
        if (isBankInterestInvoice) return prev.startsWith('635') ? prev : '635';
        if (prev.startsWith('635') || prev.startsWith('642') || prev.startsWith('641') || prev === '811') {
          return prev;
        }
        return stationId ? '641' : '6427';
      });
    } else if (postingMode === 'ASSET_OR_TOOL') {
      setDebitAccount(assetKind === 'TOOL' ? '242' : assetKind === 'INTANGIBLE' ? '213' : '211');
      setUsefulMonths(assetKind === 'TOOL' ? 12 : assetKind === 'INTANGIBLE' ? 36 : 60);
    }
  }, [postingMode, assetKind, isInbound, stationId, isBankInterestInvoice]);

  const stationTanks = useMemo(() => {
    const list = Array.isArray(tankBaremTables) ? tankBaremTables : [];
    if (!stationId) return list;
    return list.filter((t) => String(t.station_id) === String(stationId));
  }, [tankBaremTables, stationId]);

  const subtotal = Number(invoice?.total_before_tax || 0);
  const envTax = Number(invoice?.env_tax_amount || 0);
  const vatAmt = Number(invoice?.total_tax || 0);
  const totalAmt = Number(invoice?.total_amount || subtotal + envTax + vatAmt);

  // Xem trước định khoản Nợ / Có tự động theo thời gian thực (khớp 100% SQL post_purchase/sales_from_gdt_rpc)
  const splitValidation = useMemo(() => {
    if (!splitAcrossStations || !canSplitStations) return null;
    const no1331 = vatGroup === 2 || vatGroup === 5;
    const baseDebit = subtotal + envTax + (no1331 ? vatAmt : 0);
    return buildValidatedStationSplits(
      stationSplitRows,
      baseDebit,
      debitAccount === '1561' ? invoiceFuelLiters : 0
    );
  }, [splitAcrossStations, canSplitStations, stationSplitRows, subtotal, envTax, vatAmt, vatGroup, debitAccount, invoiceFuelLiters]);

  const previewLines = useMemo(() => {
    const lines = [];
    if (isInbound) {
      const no1331 = vatGroup === 2 || vatGroup === 5;
      const baseDebit = subtotal + envTax + (no1331 ? vatAmt : 0);
      if (splitAcrossStations && canSplitStations && splitValidation?.valid && splitValidation.splits.length > 0) {
        splitValidation.splits.forEach((sp) => {
          const st = stations.find((s) => String(s.id) === String(sp.station_id));
          const stCode = st?.station_code || st?.code || 'Trạm';
          lines.push({
            debit: debitAccount,
            credit: creditAccount,
            amount: sp.amount,
            note: `Phân bổ về ${stCode}${sp.quantity_liters > 0 ? ` (${sp.quantity_liters.toLocaleString('vi-VN')} Lít)` : ''}`,
          });
        });
      } else if (baseDebit > 0) {
        lines.push({
          debit: debitAccount,
          credit: creditAccount,
          amount: baseDebit,
          note:
            envTax > 0 && no1331
              ? `Tiền hàng + BVMT (${fmtVnd(envTax)}) + VAT gộp (Nhóm ${vatGroup} cấm 1331)`
              : envTax > 0
                ? `Tiền hàng (${fmtVnd(subtotal)}) + Thuế BVMT gộp giá vốn (${fmtVnd(envTax)})`
                : no1331
                  ? `Tiền hàng + VAT gộp (Nhóm ${vatGroup}: không khấu trừ 1331)`
                  : 'Giá trị hàng hóa / dịch vụ trước thuế',
        });
      }
      if (!no1331 && vatAmt > 0) {
        lines.push({
          debit: '1331',
          credit: creditAccount,
          amount: vatAmt,
          note: `Thuế GTGT đầu vào khấu trừ (Nhóm ${vatGroup})`,
        });
      }
    } else {
      if (subtotal + envTax > 0) {
        lines.push({
          debit: debitAccount,
          credit: creditAccount,
          amount: subtotal + envTax,
          note: 'Doanh thu bán hàng chưa thuế GTGT',
        });
      }
      if (vatAmt > 0) {
        lines.push({
          debit: debitAccount,
          credit: '33311',
          amount: vatAmt,
          note: 'Thuế GTGT đầu ra phải nộp',
        });
      }
      if (postCogs && Number(cogsAmount) > 0) {
        lines.push({
          debit: '632',
          credit: '1561',
          amount: Number(cogsAmount),
          note: 'Phiếu xuất kho ghi nhận giá vốn hàng bán (PXK)',
        });
      }
    }
    return lines;
  }, [isInbound, subtotal, envTax, vatAmt, vatGroup, debitAccount, creditAccount, postCogs, cogsAmount, splitAcrossStations, canSplitStations, splitValidation, stations]);

  if (!invoice) return null;

  const handleQuickCreatePartner = async () => {
    if (typeof quickCreatePartner !== 'function') return;
    setCreatingPartner(true);
    setErrorMsg('');
    try {
      const taxCode = String(isInbound ? invoice.seller_tax_code : invoice.buyer_tax_code || '').trim();
      const rawName = String(isInbound ? invoice.seller_name : invoice.buyer_name || '').trim();
      const name = rawName || (isRetailOutbound ? 'Khách lẻ tại trạm (Tiền mặt / QR / POS)' : '');
      if (!name) throw new Error('Hóa đơn thiếu tên đối tác để tạo nhanh.');
      const res = await quickCreatePartner({
        partner_code: isRetailOutbound ? 'KHACH_LE' : taxCode || undefined,
        partner_name: name,
        tax_code: taxCode || null,
        partner_type: isInbound ? 'SUPPLIER' : 'CUSTOMER',
        is_supplier: isInbound,
        is_customer: !isInbound,
      });
      if (res && res.ok === false) {
        throw new Error(res.error || 'Không tạo nhanh được đối tác.');
      }
      const createdId = res?.data?.id || res?.partner?.id || res?.id || '';
      if (createdId) setPartnerId(createdId);
      await refreshStationInfrastructure?.();
    } catch (err) {
      setErrorMsg(err?.message || 'Không tạo nhanh được đối tác.');
    } finally {
      setCreatingPartner(false);
    }
  };

  const handleAddTankRow = () => {
    const firstTank = stationTanks[0];
    setTankAllocations((prev) => [
      ...prev,
      {
        tank_id: firstTank?.id || '',
        actual_liters: '',
        unit_price: '',
      },
    ]);
  };

  const handleSubmit = async () => {
    if (blockedByTct) {
      setErrorMsg(`Hóa đơn đang ở trạng thái TCT [${tctMeta.label}] — bị chặn hạch toán!`);
      return;
    }
    if (!isInbound && !stationId) {
      setErrorMsg('Hạch toán doanh thu 5111 bắt buộc chọn Trạm xăng dầu!');
      return;
    }
    if (isInbound && creditAccount.startsWith('331') && !partnerId) {
      setErrorMsg('Hạch toán công nợ 331 bắt buộc chọn Nhà cung cấp (hoặc bấm "Tạo nhanh đối tác")!');
      return;
    }
    if (!isInbound && debitAccount.startsWith('131') && !partnerId && !poolToRetail) {
      setErrorMsg('Hạch toán công nợ 131 bắt buộc chọn Khách hàng B2B (hoặc bấm "Tạo nhanh đối tác")!');
      return;
    }
    if (!isCitDeductible && !taxExclusionReason.trim()) {
      setErrorMsg('Vui lòng nhập lý do loại trừ chi phí không được trừ TNDN (Chỉ tiêu B4).');
      return;
    }

    setSubmitting(true);
    setErrorMsg('');
    try {
      let result;
      if (isInbound) {
        let stationAllocationsPayload = undefined;
        let cleanAllocs =
          postingMode === 'INVENTORY_STOCK'
            ? tankAllocations
                .filter((a) => a.tank_id && Number(a.actual_liters) > 0)
                .map((a) => ({
                  tank_id: a.tank_id,
                  actual_liters: Number(a.actual_liters),
                  doc_liters: Number(a.actual_liters),
                  unit_price: Number(a.unit_price || 0),
                }))
            : [];

        if (splitAcrossStations && canSplitStations) {
          if (!splitValidation?.valid) {
            setErrorMsg(splitValidation?.error || 'Số liệu phân bổ về nhiều trạm chưa khớp giá trị hóa đơn.');
            setSubmitting(false);
            return;
          }
          stationAllocationsPayload = splitValidation.splits;
          // Nếu kế toán chọn luôn bồn ở từng trạm trong bảng chia xe ghép -> tự động đổ vào tank_allocations
          if (postingMode === 'INVENTORY_STOCK' && cleanAllocs.length === 0) {
            const splitTanks = splitValidation.splits
              .filter((sp) => sp.tank_id && Number(sp.quantity_liters) > 0)
              .map((sp) => ({
                tank_id: sp.tank_id,
                actual_liters: Number(sp.quantity_liters),
                doc_liters: Number(sp.quantity_liters),
                unit_price:
                  Number(sp.quantity_liters) > 0
                    ? Math.round(Number(sp.amount) / Number(sp.quantity_liters))
                    : 0,
                amount: Number(sp.amount),
              }));
            if (splitTanks.length > 0) cleanAllocs = splitTanks;
          }
        }

        const rawSubtotal = Number(invoice.total_before_tax || 0);
        const rawEnvTax = Number(invoice.env_tax_amount || 0);
        const rawVat = Number(invoice.total_tax || 0);
        const rawTotal = Number(invoice.total_amount || 0);
        const effectiveSubtotal =
          rawSubtotal > 0
            ? rawSubtotal
            : Math.max(0, Math.round((rawTotal - rawEnvTax - rawVat) * 100) / 100);

        result = await postPurchaseFromGdt({
          gdt_invoice_id: invoice.id,
          station_id: splitAcrossStations && canSplitStations ? null : stationId || null,
          supplier_id: partnerId || null,
          posting_mode: postingMode,
          debit_account: debitAccount,
          credit_account: creditAccount,
          subtotal_amount: effectiveSubtotal,
          env_tax_amount: rawEnvTax,
          vat_amount: rawVat,
          total_amount: rawTotal,
          vat_group: vatGroup,
          is_cit_deductible: isCitDeductible,
          tax_exclusion_reason: taxExclusionReason.trim() || null,
          description: description.trim(),
          tank_allocations: cleanAllocs,
          station_allocations: stationAllocationsPayload,
          asset_kind: postingMode === 'ASSET_OR_TOOL' ? (assetKind === 'TOOL' ? 'TOOL' : 'ASSET') : undefined,
          useful_life_months: postingMode === 'ASSET_OR_TOOL' && assetKind !== 'TOOL' ? Number(usefulMonths || 60) : undefined,
          allocation_months: postingMode === 'ASSET_OR_TOOL' && assetKind === 'TOOL' ? Number(usefulMonths || 12) : undefined,
          idempotency_key: `gdt-pi:${invoice.id}:v${invoice.version || 1}`,
        });
      } else {
        const useRetailPool = Boolean(poolToRetail && debitAccount.startsWith('131'));
        result = await postSalesFromGdt({
          gdt_invoice_id: invoice.id,
          station_id: stationId,
          customer_id: useRetailPool ? (partnerId || null) : (partnerId || null),
          use_retail_partner: useRetailPool,
          debit_account: debitAccount,
          revenue_account: creditAccount,
          description: description.trim(),
          post_cogs: Boolean(postCogs && Number(cogsAmount) > 0),
          cogs_amount: Number(cogsAmount || 0),
          idempotency_key: `gdt-si:${invoice.id}:v${invoice.version || 1}`,
        });
      }

      await refreshAccountingPeriod?.({ silent: true });
      if ((postingMode === 'INVENTORY_STOCK' && tankAllocations.length > 0) || (poolToRetail && !partnerId)) {
        await refreshStationInfrastructure?.();
      }
      onSuccess?.(result);
    } catch (err) {
      setErrorMsg(err?.message || 'Lỗi khi hạch toán hóa đơn.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[110] bg-slate-900/45 flex justify-end overscroll-contain"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-white h-full flex flex-col border-l border-[var(--line)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--line)] bg-[var(--surface-2)] flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2 py-0.5 rounded text-[11px] font-bold uppercase tracking-wide bg-teal-100 text-teal-800">
                {isInbound ? 'Hạch toán Mua vào 1-chạm' : 'Hạch toán Bán ra B2B'}
              </span>
              <span
                className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                  blockedByTct ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'
                }`}
              >
                {tctMeta.label}
              </span>
            </div>
            <h3 className="text-base font-bold text-slate-900 mt-1 truncate">
              HĐ {invoice.invoice_series}/{invoice.invoice_no} • Ngày {invoice.invoice_date}
            </h3>
            <p className="text-xs text-slate-600 truncate">
              {isInbound ? invoice.seller_name : invoice.buyer_name} — MST:{' '}
              <span className="font-mono font-semibold">
                {isInbound ? invoice.seller_tax_code : invoice.buyer_tax_code || 'Khách lẻ'}
              </span>
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {invoice.xml_storage_path && (
              <PrivateAttachmentPreview
                storagePath={invoice.xml_storage_path}
                label="Xem XML"
                compact
              />
            )}
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-lg border border-[var(--line)] bg-white hover:bg-slate-100 flex items-center justify-center text-slate-600 cursor-pointer"
              aria-label="Đóng"
            >
              <i className="ph ph-x text-base" />
            </button>
          </div>
        </div>

        {/* Summary Strip */}
        <div className="px-5 py-2.5 bg-slate-50 border-b border-[var(--line)] grid grid-cols-4 gap-2 text-xs">
          <div>
            <div className="text-[11px] text-slate-500">Tiền hàng</div>
            <div className="font-bold tabular-nums text-slate-900">{fmtVnd(subtotal)}</div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Thuế BVMT</div>
            <div className="font-bold tabular-nums text-amber-700">{fmtVnd(envTax)}</div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Thuế GTGT</div>
            <div className="font-bold tabular-nums text-blue-700">{fmtVnd(vatAmt)}</div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Tổng thanh toán</div>
            <div className="font-bold tabular-nums text-teal-800">{fmtVnd(totalAmt)}</div>
          </div>
        </div>

        {/* 3 Sub-tabs chuẩn MISA */}
        <div className="px-5 pt-3 border-b border-[var(--line)] flex items-center gap-1 bg-white">
          {[
            { id: 'VOUCHER', label: isInbound ? '1. Chứng từ Mua' : '1. Chứng từ Bán', icon: 'ph-file-text' },
            { id: 'STOCK', label: isInbound ? '2. Nhập bồn / Kho' : '2. Xuất kho giá vốn', icon: 'ph-gas-can' },
            { id: 'TAX', label: '3. Hóa đơn & Thuế (Nhóm 1–5)', icon: 'ph-receipt' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 cursor-pointer ${
                subTab === t.id
                  ? 'border-teal-600 text-teal-800 bg-teal-50/40'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <i className={`ph ${t.icon} text-sm`} />
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-start gap-2">
              <i className="ph ph-warning-circle text-base shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {subTab === 'VOUCHER' && (
            <div className="space-y-4">
              {isInbound && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Loại chứng từ hạch toán
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { id: 'INVENTORY_STOCK', label: 'Mua hàng nhập kho', sub: 'Nợ 1561 + BVMT' },
                      { id: 'SERVICE_EXPENSE', label: 'Mua dịch vụ / Chi phí', sub: 'Nợ 641 / 642' },
                      { id: 'ASSET_OR_TOOL', label: 'Mua TSCĐ / CCDC', sub: 'Nợ 211 / 242' },
                    ].map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setPostingMode(m.id)}
                        className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                          postingMode === m.id
                            ? 'border-teal-600 bg-teal-50 text-teal-900'
                            : 'border-[var(--line)] bg-white hover:bg-slate-50 text-slate-700'
                        }`}
                      >
                        <div className="text-xs font-bold">{m.label}</div>
                        <div className="text-[11px] text-slate-500">{m.sub}</div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {isInbound && postingMode === 'ASSET_OR_TOOL' && (
                <div className="grid grid-cols-2 gap-3 p-3 rounded-lg bg-slate-50 border border-[var(--line)]">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Phân loại tài sản</label>
                    <select
                      value={assetKind}
                      onChange={(e) => setAssetKind(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs rounded-lg border border-[var(--line)] bg-white"
                    >
                      <option value="ASSET">Tài sản cố định hữu hình (TK 211)</option>
                      <option value="INTANGIBLE">Tài sản cố định vô hình / Phần mềm (TK 213)</option>
                      <option value="TOOL">CCDC / Chi phí trả trước (TK 242)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Số tháng khấu hao / phân bổ
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={usefulMonths}
                      onChange={(e) => setUsefulMonths(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs rounded-lg border border-[var(--line)] bg-white"
                    />
                  </div>
                </div>
              )}

              {/* Đối tác & Trạm */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-semibold text-slate-700">
                      {isInbound ? 'Nhà cung cấp (331)' : isRetailOutbound ? 'Khách hàng (131 — Khách lẻ)' : 'Khách hàng B2B (131)'}
                    </label>
                    {!partnerId && (
                      <button
                        type="button"
                        onClick={handleQuickCreatePartner}
                        disabled={creatingPartner}
                        className="text-[11px] font-bold text-teal-700 hover:underline cursor-pointer"
                      >
                        {creatingPartner ? 'Đang tạo...' : isRetailOutbound ? '+ Tạo KHACH_LE' : '+ Tạo nhanh từ MST'}
                      </button>
                    )}
                  </div>
                  <SearchableSelect
                    allowEmpty
                    value={partnerId}
                    placeholder={poolToRetail ? '-- Tự động gắn KHACH_LE (Khách lẻ & Vãng lai) --' : '-- Chọn đối tác --'}
                    emptyLabel={poolToRetail ? '-- Tự động gắn KHACH_LE (Khách lẻ & Vãng lai) --' : '-- Chọn đối tác --'}
                    searchPlaceholder="Gõ tên NCC, KH B2B hoặc MST..."
                    dropdownMinWidth={320}
                    options={(partners || []).map((p) => ({
                      value: String(p.id),
                      label: `${p.partner_code ? `[${p.partner_code}] ` : ''}${p.partner_name || p.name}${p.tax_code ? ` (${p.tax_code})` : ''}`,
                      sublabel: p.tax_code || p.partner_code || '',
                      keywords: `${p.partner_name || p.name} ${p.short_name || ''} ${p.tax_code || ''} ${p.partner_code || ''}`,
                    }))}
                    onChange={(val) => setPartnerId(val)}
                    className="py-2 rounded-lg"
                  />
                  {!isInbound && !isRetailOutbound && debitAccount.startsWith('131') && (
                    <label className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={poolToRetail}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setPoolToRetail(checked);
                          if (checked) {
                            const retailP = (partners || []).find(
                              (p) => String(p.partner_code || '').trim().toUpperCase() === 'KHACH_LE'
                            );
                            setPartnerId(retailP?.id || '');
                          } else {
                            const targetTax = String(invoice?.buyer_tax_code || '').trim();
                            const indivP = (partners || []).find(
                              (p) => targetTax && String(p.tax_code || '').trim() === targetTax
                            );
                            setPartnerId(indivP?.id || '');
                          }
                        }}
                      />
                      <span>
                        Gom công nợ 131 vào bể chung <strong>KHACH_LE</strong> (khách vãng lai thanh toán ngay, vẫn giữ MST trên bảng kê VAT)
                      </span>
                    </label>
                  )}
                  {poolToRetail && debitAccount.startsWith('131') && (
                    <p className="text-[11px] text-teal-700 mt-1">
                      Khi ghi sổ, Sổ Cái 131 sẽ gắn đối tượng <strong>KHACH_LE</strong> để chốt Tiền mặt (1111) &amp; Sao kê QR/POS (1121).
                    </p>
                  )}
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-semibold text-slate-700">
                      Trạm xăng dầu / Bộ phận {!isInbound && <span className="text-rose-600">*</span>}
                    </label>
                    {canSplitStations && (
                      <button
                        type="button"
                        onClick={() => {
                          const next = !splitAcrossStations;
                          setSplitAcrossStations(next);
                          if (next && stationSplitRows.length === 0) {
                            const no1331 = vatGroup === 2 || vatGroup === 5;
                            const baseDebit = subtotal + envTax + (no1331 ? vatAmt : 0);
                            const firstTwo = stations.slice(0, 2);
                            const halfLiters = invoiceFuelLiters > 0 ? Math.round(invoiceFuelLiters / 2) : 0;
                            const halfAmt = Math.round(baseDebit / 2);
                            setStationSplitRows(
                              firstTwo.map((s, idx) => ({
                                station_id: s.id,
                                tank_id: '',
                                quantity_liters:
                                  debitAccount === '1561' && invoiceFuelLiters > 0
                                    ? idx === 0
                                      ? halfLiters
                                      : Math.max(0, invoiceFuelLiters - halfLiters)
                                    : 0,
                                amount:
                                  debitAccount === '1562' || invoiceFuelLiters <= 0
                                    ? idx === 0
                                      ? halfAmt
                                      : Math.max(0, baseDebit - halfAmt)
                                    : 0,
                              }))
                            );
                          }
                        }}
                        className="text-[11px] font-bold text-teal-700 hover:underline cursor-pointer"
                      >
                        {splitAcrossStations ? '← Nhập thẳng 1 trạm' : '+ Chia xe ghép 2 trạm'}
                      </button>
                    )}
                  </div>
                  {!splitAcrossStations ? (
                    <select
                      value={stationId}
                      onChange={(e) => setStationId(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs rounded-lg border border-[var(--line)] bg-white"
                    >
                      {isInbound && <option value="">Văn phòng công ty (VP)</option>}
                      {(stations || []).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.station_code || s.code} — {s.station_name || s.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="px-2.5 py-2 text-xs rounded-lg border border-teal-200 bg-teal-50/70 text-teal-900 font-semibold">
                      Đang bật chế độ chia xe ghép nhiều trạm bên dưới
                    </div>
                  )}
                  {!isInbound && serialAutoHint?.hasRules && (
                    <p
                      className={`text-[11px] mt-1 font-medium ${
                        serialAutoHint.matched ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {serialAutoHint.matched
                        ? `Tự động gắn Trạm ${serialAutoHint.stationCode} theo ký hiệu ${serialAutoHint.serial}.`
                        : `Ký hiệu ${serialAutoHint.serial} chưa khai báo trong Cài đặt → Chi nhánh & Trạm.`}
                    </p>
                  )}
                </div>
              </div>

              {/* Khung chia xe ghép nhiều trạm (1561 xăng dầu hoặc 1562 cước vận chuyển) */}
              {splitAcrossStations && canSplitStations && (
                <div className="p-3 rounded-lg border border-teal-200 bg-teal-50/40 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-800">
                      Phân bổ {debitAccount === '1562' ? 'cước vận chuyển (1562)' : 'xăng dầu nhập kho (1561)'} cho từng cửa hàng
                    </span>
                    <span className="text-[11px] text-slate-600 font-mono">
                      {debitAccount === '1561' && invoiceFuelLiters > 0
                        ? `Tổng HĐ: ${invoiceFuelLiters.toLocaleString('vi-VN')} Lít`
                        : `Giá trị phân bổ: ${fmtVnd(subtotal + envTax + (vatGroup === 2 || vatGroup === 5 ? vatAmt : 0))}`}
                    </span>
                  </div>

                  <div className="space-y-2">
                    {stationSplitRows.map((row, idx) => {
                      const rowTanks = (tankBaremTables || []).filter(
                        (t) => String(t.station_id) === String(row.station_id)
                      );
                      return (
                        <div key={idx} className="grid grid-cols-12 gap-2 items-center bg-white p-2 rounded border border-slate-200">
                          <div className="col-span-4">
                            <select
                              value={row.station_id}
                              onChange={(e) => {
                                const val = e.target.value;
                                setStationSplitRows((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, station_id: val, tank_id: '' } : r))
                                );
                              }}
                              className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded bg-white font-semibold"
                            >
                              {(stations || []).map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.station_code || s.code} — {s.station_name || s.name}
                                </option>
                              ))}
                            </select>
                          </div>
                          {debitAccount === '1561' && invoiceFuelLiters > 0 ? (
                            <>
                              <div className="col-span-4">
                                <select
                                  value={row.tank_id || ''}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setStationSplitRows((prev) =>
                                      prev.map((r, i) => (i === idx ? { ...r, tank_id: val } : r))
                                    );
                                  }}
                                  className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded bg-white"
                                >
                                  <option value="">-- Bồn chứa (tùy chọn) --</option>
                                  {rowTanks.map((t) => (
                                    <option key={t.id} value={t.id}>
                                      {t.tank_code} ({t.item_code || t.fuel_type})
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div className="col-span-3">
                                <input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  placeholder="Số lít"
                                  value={row.quantity_liters}
                                  onChange={(e) => {
                                    const val = Number(e.target.value || 0);
                                    setStationSplitRows((prev) =>
                                      prev.map((r, i) => (i === idx ? { ...r, quantity_liters: val } : r))
                                    );
                                  }}
                                  className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded font-mono text-right font-semibold"
                                />
                              </div>
                            </>
                          ) : (
                            <div className="col-span-7">
                              <input
                                type="number"
                                min="0"
                                step="1000"
                                placeholder="Số tiền phân bổ (VNĐ)"
                                value={row.amount}
                                onChange={(e) => {
                                  const val = Number(e.target.value || 0);
                                  setStationSplitRows((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, amount: val } : r))
                                  );
                                }}
                                className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded font-mono text-right font-semibold"
                              />
                            </div>
                          )}
                          <div className="col-span-1 text-right">
                            {stationSplitRows.length > 1 && (
                              <button
                                type="button"
                                onClick={() => setStationSplitRows((prev) => prev.filter((_, i) => i !== idx))}
                                className="text-rose-500 hover:text-rose-700 cursor-pointer"
                                title="Xóa dòng"
                              >
                                <i className="ph ph-trash text-sm" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() =>
                        setStationSplitRows((prev) => [
                          ...prev,
                          { station_id: stations[prev.length % stations.length]?.id || '', tank_id: '', quantity_liters: 0, amount: 0 },
                        ])
                      }
                      className="text-[11px] font-semibold text-teal-700 hover:underline cursor-pointer"
                    >
                      + Thêm dòng trạm / bồn
                    </button>
                    {splitValidation && (
                      <span
                        className={`text-[11px] font-semibold ${
                          splitValidation.valid ? 'text-emerald-700' : 'text-rose-600'
                        }`}
                      >
                        {splitValidation.valid ? 'Khớp 100% giá trị hóa đơn' : splitValidation.error}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Tài khoản Nợ / Có */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {isInbound ? 'TK Nợ (Kho / Chi phí / TS)' : 'TK Nợ (Công nợ / Tiền)'}
                  </label>
                  <select
                    value={debitAccount}
                    onChange={(e) => setDebitAccount(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs rounded-lg border border-[var(--line)] bg-white font-mono"
                  >
                    {isInbound ? (
                      <>
                        <optgroup label="Chi phí tài chính & Lãi vay (TK 635)">
                          <option value="635">635 — Chi phí tài chính (Lãi tiền vay ngân hàng)</option>
                          <option value="6351">6351 — Chi phí lãi vay chi tiết</option>
                        </optgroup>
                        <optgroup label="Kho hàng hóa & Vật tư (156 / 153 / 152)">
                          <option value="1561">1561 — Hàng hóa xăng dầu / nhớt</option>
                          <option value="1562">1562 — Chi phí thu mua vận chuyển</option>
                          <option value="153">153 — Công cụ, dụng cụ nhập kho</option>
                          <option value="152">152 — Nguyên liệu, vật liệu</option>
                        </optgroup>
                        <optgroup label="Chi phí bán hàng & Quản lý (641 / 642 / 811)">
                          <option value="641">641 — Chi phí bán hàng tại trạm</option>
                          <option value="6417">6417 — Chi phí dịch vụ mua ngoài tại trạm</option>
                          <option value="6418">6418 — Chi phí bằng tiền khác tại trạm</option>
                          <option value="642">642 — Chi phí quản lý doanh nghiệp</option>
                          <option value="6421">6421 — Chi phí nhân viên quản lý</option>
                          <option value="6427">6427 — Chi phí dịch vụ mua ngoài VP (phí NH, phần mềm...)</option>
                          <option value="6428">6428 — Chi phí quản lý bằng tiền khác</option>
                          <option value="811">811 — Chi phí khác</option>
                        </optgroup>
                        <optgroup label="TSCĐ & Chi phí trả trước (211 / 213 / 242)">
                          <option value="211">211 — Tài sản cố định hữu hình</option>
                          <option value="213">213 — Tài sản cố định vô hình (Phần mềm, bản quyền)</option>
                          <option value="242">242 — Chi phí trả trước / CCDC phân bổ</option>
                        </optgroup>
                        {customInboundDebitOptions.length > 0 && (
                          <optgroup label="Tiểu khoản doanh nghiệp tự mở (TT99)">
                            {customInboundDebitOptions.map((opt) => (
                              <option key={opt.code} value={opt.code}>
                                {opt.code} — {opt.name}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </>
                    ) : (
                      <>
                        <option value="131">131 — Phải thu khách hàng B2B</option>
                        <optgroup label="Quỹ tiền mặt (1111)">
                          {paymentAccountGroups.cashSafes.map((opt) => (
                            <option key={opt.code} value={opt.code}>
                              {opt.label}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Tài khoản ngân hàng công ty (1121)">
                          <option value="1121">1121 — Tiền gửi ngân hàng (chung)</option>
                          {paymentAccountGroups.bankAccounts.map((opt) => (
                            <option key={opt.code} value={opt.code}>
                              {opt.label}
                            </option>
                          ))}
                        </optgroup>
                      </>
                    )}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {isInbound ? 'TK Có (Thanh toán / Công nợ)' : 'TK Có (Doanh thu)'}
                  </label>
                  <select
                    value={creditAccount}
                    onChange={(e) => setCreditAccount(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs rounded-lg border border-[var(--line)] bg-white font-mono"
                  >
                    {isInbound ? (
                      <>
                        <option value="331">331 — Chưa thanh toán (Công nợ NCC)</option>
                        <optgroup label="Tài khoản ngân hàng công ty (1121)">
                          {paymentAccountGroups.bankAccounts.map((opt) => (
                            <option key={opt.code} value={opt.code}>
                              {opt.label}
                            </option>
                          ))}
                          <option value="1121">1121 — Chuyển khoản ngân hàng (chung)</option>
                        </optgroup>
                        <optgroup label="Quỹ tiền mặt VP & Két trạm (1111)">
                          {paymentAccountGroups.cashSafes.map((opt) => (
                            <option key={opt.code} value={opt.code}>
                              {opt.label}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Tạm ứng & Phải trả khác (141 / 335 / 3388)">
                          <option value="141">141 — Tạm ứng nhân viên thanh toán</option>
                          <option value="335">335 — Chi phí phải trả (trích trước lãi vay)</option>
                          {paymentAccountGroups.customPayablesAndAdvances.map((opt) => (
                            <option key={opt.code} value={opt.code}>
                              {opt.label}
                            </option>
                          ))}
                        </optgroup>
                      </>
                    ) : (
                      <>
                        <option value="5111">5111 — Doanh thu bán hàng</option>
                        <option value="5113-BCC">5113-BCC — Doanh thu chia sẻ BCC</option>
                      </>
                    )}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Diễn giải chứng từ</label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-[var(--line)] bg-white"
                />
              </div>

              {/* Danh sách dòng hàng từ XML/TCT */}
              {Array.isArray(invoice.items) && invoice.items.length > 0 && (
                <div className="border border-[var(--line)] rounded-lg overflow-hidden">
                  <div className="px-3 py-2 bg-slate-50 border-b border-[var(--line)] text-xs font-bold text-slate-700">
                    Chi tiết dòng hàng hóa đơn ({invoice.items.length} dòng)
                  </div>
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50/70 text-slate-500">
                      <tr>
                        <th className="text-left px-3 py-1.5">Tên hàng hóa / dịch vụ</th>
                        <th className="text-right px-2 py-1.5">SL</th>
                        <th className="text-right px-3 py-1.5">Thành tiền</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {invoice.items.map((it, idx) => (
                        <tr key={idx}>
                          <td className="px-3 py-1.5 text-slate-800">
                            {resolveInvoiceItemDisplayName(it, it.lineName || '—')}
                          </td>
                          <td className="px-2 py-1.5 text-right tabular-nums text-slate-600">
                            {Number(it.quantity || 0).toLocaleString('vi-VN')} {it.unit || ''}
                          </td>
                          <td className="px-3 py-1.5 text-right tabular-nums font-semibold text-slate-800">
                            {fmtVnd(it.pre_tax_amount ?? it.preTaxAmount ?? 0)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {subTab === 'STOCK' && (
            <div className="space-y-4">
              {isInbound ? (
                postingMode === 'INVENTORY_STOCK' ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-xs font-bold text-slate-800">
                          Phân bổ nhập bồn ngầm (ghi `tank_deliveries` & tăng tồn bồn)
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Tùy chọn: nếu trạm đã nhập phiếu xe bồn trước đó, có thể bỏ trống để tránh cộng đúp tồn bồn.
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={handleAddTankRow}
                        className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-teal-600 text-white hover:bg-teal-700 cursor-pointer"
                      >
                        + Thêm dòng bồn
                      </button>
                    </div>

                    {tankAllocations.length === 0 ? (
                      <div className="p-4 rounded-lg border border-dashed border-[var(--line)] text-center text-xs text-slate-500">
                        Chưa chọn bồn phân bổ (chỉ ghi sổ kế toán 1561, không cộng lại tồn bồn).
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {tankAllocations.map((row, idx) => (
                          <div key={idx} className="grid grid-cols-12 gap-2 items-center p-2.5 rounded-lg bg-slate-50 border border-[var(--line)]">
                            <select
                              value={row.tank_id}
                              onChange={(e) =>
                                setTankAllocations((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, tank_id: e.target.value } : r))
                                )
                              }
                              className="col-span-5 px-2 py-1.5 text-xs rounded border border-[var(--line)] bg-white"
                            >
                              <option value="">-- Chọn bồn --</option>
                              {stationTanks.map((tk) => (
                                <option key={tk.id} value={tk.id}>
                                  {tk.tank_code} — {tk.tank_name || tk.item_code}
                                </option>
                              ))}
                            </select>
                            <input
                              type="number"
                              placeholder="Số lít thực nhập"
                              value={row.actual_liters}
                              onChange={(e) =>
                                setTankAllocations((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, actual_liters: e.target.value } : r))
                                )
                              }
                              className="col-span-3 px-2 py-1.5 text-xs rounded border border-[var(--line)] bg-white"
                            />
                            <input
                              type="number"
                              placeholder="Đơn giá (đ/L)"
                              value={row.unit_price}
                              onChange={(e) =>
                                setTankAllocations((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, unit_price: e.target.value } : r))
                                )
                              }
                              className="col-span-3 px-2 py-1.5 text-xs rounded border border-[var(--line)] bg-white"
                            />
                            <button
                              type="button"
                              onClick={() => setTankAllocations((prev) => prev.filter((_, i) => i !== idx))}
                              className="col-span-1 text-rose-600 hover:bg-rose-50 rounded p-1 cursor-pointer"
                            >
                              <i className="ph ph-trash text-sm" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="p-4 rounded-lg bg-slate-50 border border-[var(--line)] text-xs text-slate-600">
                    Chế độ hiện tại là <strong>{postingMode === 'SERVICE_EXPENSE' ? 'Mua dịch vụ / Chi phí' : 'Mua TSCĐ / CCDC'}</strong> nên không phát sinh nhập kho bồn xăng dầu.
                  </div>
                )
              ) : (
                <div className="space-y-3 p-4 rounded-lg bg-slate-50 border border-[var(--line)]">
                  <label className="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={postCogs}
                      onChange={(e) => setPostCogs(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    <span>Lập kèm Phiếu xuất kho ghi nhận giá vốn (Nợ 632 / Có 1561)</span>
                  </label>
                  {postCogs && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Tổng giá vốn xuất kho (VNĐ)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={cogsAmount}
                        onChange={(e) => setCogsAmount(e.target.value)}
                        className="w-full px-3 py-2 text-xs rounded-lg border border-[var(--line)] bg-white"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {subTab === 'TAX' && (
            <div className="space-y-4">
              {isInbound && (
                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-2">
                    Phân loại Nhóm thuế GTGT (chuẩn HTKK 01/GTGT)
                  </label>
                  <div className="space-y-2">
                    {VAT_GROUPS.map((g) => (
                      <label
                        key={g.id}
                        className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer transition-colors ${
                          vatGroup === g.id
                            ? g.id === 2 || g.id === 5
                              ? 'border-amber-500 bg-amber-50/70'
                              : 'border-teal-600 bg-teal-50/60'
                            : 'border-[var(--line)] bg-white hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="radio"
                          name="gdt_vat_group"
                          checked={vatGroup === g.id}
                          onChange={() => setVatGroup(g.id)}
                          className="mt-0.5"
                        />
                        <div>
                          <div className="text-xs font-bold text-slate-900">{g.title}</div>
                          <div className="text-[11px] text-slate-600">{g.short}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="p-3.5 rounded-lg bg-slate-50 border border-[var(--line)] space-y-2.5">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="text-xs font-bold text-slate-800">
                      Chi phí được trừ khi tính thuế TNDN
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Tắt công tắc này nếu chứng từ không đủ điều kiện thuế TNDN — hệ thống tự cộng vào Chỉ tiêu B4.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={isCitDeductible}
                    onChange={(e) => setIsCitDeductible(e.target.checked)}
                    className="w-4 h-4 accent-teal-600"
                  />
                </label>

                {!isCitDeductible && (
                  <div>
                    <label className="block text-xs font-semibold text-rose-700 mb-1">
                      Lý do loại trừ thuế TNDN (Chỉ tiêu B4) *
                    </label>
                    <input
                      type="text"
                      placeholder="VD: Chi phí không phục vụ SXKD / Thanh toán tiền mặt >= 5 triệu..."
                      value={taxExclusionReason}
                      onChange={(e) => setTaxExclusionReason(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-rose-300 bg-white"
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Live Journal Entry Preview */}
          <div className="border border-teal-200 rounded-lg overflow-hidden bg-teal-50/30">
            <div className="px-3 py-2 bg-teal-50 border-b border-teal-200 flex items-center justify-between">
              <span className="text-xs font-bold text-teal-900 flex items-center gap-1.5">
                <i className="ph ph-scales text-sm" />
                Xem trước định khoản Sổ cái TT99
              </span>
              {!isCitDeductible && (
                <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-700 text-[10px] font-bold">
                  Gắn cờ B4 TNDN
                </span>
              )}
            </div>
            <table className="w-full text-xs">
              <thead className="text-slate-500 border-b border-teal-100">
                <tr>
                  <th className="text-left px-3 py-1.5">TK Nợ</th>
                  <th className="text-left px-3 py-1.5">TK Có</th>
                  <th className="text-right px-3 py-1.5">Số tiền</th>
                  <th className="text-left px-3 py-1.5">Giải thích tự động</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-teal-100/70">
                {previewLines.map((ln, idx) => (
                  <tr key={idx}>
                    <td className="px-3 py-1.5 font-mono font-bold text-teal-800">{ln.debit}</td>
                    <td className="px-3 py-1.5 font-mono font-bold text-slate-800">{ln.credit}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums font-bold text-slate-900">
                      {fmtVnd(ln.amount)}
                    </td>
                    <td className="px-3 py-1.5 text-slate-600">{ln.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[var(--line)] bg-[var(--surface-2)] flex items-center justify-between gap-3">
          <div className="text-[11px] text-slate-500">
            Số chứng từ sinh tự động bởi PostgreSQL • Chống trùng Idempotency
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-[var(--line)] bg-white hover:bg-slate-100 text-slate-700 cursor-pointer"
            >
              Đóng
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={submitting || blockedByTct}
              className="px-4 py-2 rounded-lg text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
            >
              <i className={`ph ${submitting ? 'ph-spinner animate-spin' : 'ph-check-circle'} text-sm`} />
              <span>{submitting ? 'Đang ghi sổ...' : 'Ghi sổ 1-chạm TT99'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
