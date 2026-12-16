import React, { useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import ErpProcessHub from '../components/ErpProcessHub';
import CurrencyInput from '../components/CurrencyInput';
import VoucherPreviewModal from '../components/VoucherPreviewModal';
import { getTodayVN, getCurrentMonthVN, formatDateVN } from '../utils/vnDate';
import { computePartnerBalances, getMonthDateRange } from '../utils/periodBalanceEngine';
import { normalizeInvoiceLineItems, buildInvoiceItemSummary } from '../utils/invoiceItemNormalizer';
import {
  Badge,
  Button,
  DataTableShell,
  EmptyState,
} from '../components/ui/IndustrialUI';

const formatVND = (val) => Math.round(Number(val || 0)).toLocaleString('vi-VN');

export default function SalesHub({ setActiveTab }) {
  const { userProfile } = useAuth();
  const roleCode = userProfile?.role_code || 'SALES';
  const isSalesRole = roleCode === 'SALES';
  const isAuthorized = roleCode === 'DIRECTOR' || roleCode === 'ACCOUNTANT' || roleCode === 'SALES';

  const {
    salesInvoices = [],
    outputInvoices = [],
    shiftLogs = [],
    creditCustomers = [],
    partners = [],
    stations = [],
    bankAccounts = [],
    allJournalEntries = [],
    openingBalances = {},
    accountingLockDate = '',
    getStationRetailPrices,
    createCashOrBankVoucher,
    addManualVoucherBatch,
  } = useData();

  const [hubTab, setHubTab] = useState('process');
  const [periodMonth, setPeriodMonth] = useState(() => getCurrentMonthVN());
  const [searchTerm, setSearchTerm] = useState('');
  const [toastMsg, setToastMsg] = useState(null);

  // Modal 1 chạm Thu tiền hóa đơn (Phiếu thu PT / Báo Có BC -> Nợ 1121|1111 / Có 131)
  const [collectModal, setCollectModal] = useState(null);
  const [collectError, setCollectError] = useState('');
  const [isCollecting, setIsCollecting] = useState(false);

  // Modal Chiết khấu sản lượng / Giảm giá hàng bán (Nợ 5211 / Có 131)
  const [discountModal, setDiscountModal] = useState(null);
  const [discountError, setDiscountError] = useState('');
  const [isSavingDiscount, setIsSavingDiscount] = useState(false);

  // Modal In A4 dùng chung (PT, BC, PXK, NVK, BBDCCN)
  const [previewDoc, setPreviewDoc] = useState(null);

  const b2bCustomers = useMemo(() => {
    const fromPartners = (partners || []).filter(
      (p) => (p.partner_type === 'CUSTOMER' || p.partner_type === 'BOTH' || p.is_customer) && p.partner_code !== 'KH-LE'
    );
    if (fromPartners.length > 0) return fromPartners;
    return (creditCustomers || []).filter((c) => !c.is_retail_pool && c.customer_code !== 'KH-LE');
  }, [partners, creditCustomers]);

  const companyBanks = useMemo(() => {
    return (bankAccounts || []).filter((b) => b.sub_account);
  }, [bankAccounts]);

  const showToast = (text, tone = 'success') => {
    setToastMsg({ text, tone });
    setTimeout(() => setToastMsg(null), 5000);
  };

  // Bảng giá bán lẻ theo trạm (KHÔNG hiển thị giá nhập hay lãi gộp)
  const stationPriceRows = useMemo(() => {
    return (stations || []).map((st) => {
      const prices = typeof getStationRetailPrices === 'function' ? getStationRetailPrices(st.id || st.station_code) : {};
      return {
        station_code: st.station_code || `CH0${st.id}`,
        station_name: st.station_name || st.name,
        region_zone: st.region_zone || (st.price_zone === 'ZONE_2' ? 2 : st.zone || 1),
        RON95_III: Number(prices?.RON95_III || 0),
        RON95_V: Number(prices?.RON95_V || 0),
        DO_005S: Number(prices?.DO_005S || 0),
        DO_0001S: Number(prices?.DO_0001S || 0),
      };
    });
  }, [stations, getStationRetailPrices]);

  // Danh sách Hóa đơn bán ra (M-Invoice + OutputInvoices)
  const salesRows = useMemo(() => {
    const combined = [...(salesInvoices || []), ...(outputInvoices || [])];
    const seen = new Set();
    const list = [];
    combined.forEach((inv, idx) => {
      const invStatus = String(inv.status || '').toUpperCase();
      if (invStatus === 'REVERSED' || invStatus === 'VOIDED') return;
      const invNo = inv.invoice_no || inv.invoice_number || `HD-${idx + 1}`;
      const key = `${invNo}-${inv.invoice_date || ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      const subPlusEnv = Math.round(
        Number(inv.subtotal_amount ?? inv.pre_tax_amount ?? inv.amount_before_vat ?? 0) + Number(inv.env_tax_amount || 0)
      );
      const vatAmt = Math.round(Number(inv.vat_amount || 0));
      const total = Math.round(Number(inv.total_amount || inv.amount_after_vat || subPlusEnv + vatAmt));
      const paid = inv.payment_status === 'PAID' ? total : Math.round(Number(inv.paid_amount || 0));
      const buyer = inv.buyer_name || inv.customer_name || 'Khách lẻ từng lần bán';
      const isB2B = Boolean(String(inv.buyer_tax_code || inv.tax_code || '').trim()) && !/khách lẻ|tổng hợp.*bán lẻ/i.test(buyer);
      const lineItems = normalizeInvoiceLineItems(inv, {
        fallbackDesc: inv.item_description || inv.fuel_name || 'Xăng dầu bán ra theo hóa đơn điện tử',
        fallbackAmount: subPlusEnv || total,
      });
      const itemDesc = buildInvoiceItemSummary(lineItems, inv.item_description || inv.fuel_name || 'Xăng dầu bán ra theo hóa đơn điện tử');
      list.push({
        rowKey: `${inv.id || idx}-${invNo}`,
        sales_invoice_id: inv.id || null,
        invoice_date: (inv.invoice_date || '').slice(0, 10),
        invoice_no: invNo,
        invoice_symbol: inv.invoice_serial || inv.invoice_symbol || inv.serial || '',
        buyer_name: buyer,
        buyer_tax_code: inv.buyer_tax_code || inv.tax_code || '',
        partner_id: inv.customer_id || inv.buyer_tax_code || buyer,
        item_desc: itemDesc,
        line_items: lineItems,
        quantity: lineItems.reduce((s, l) => s + Number(l.raw_qty || 0), 0),
        unit_price: lineItems[0]?.unit_price || 0,
        pre_tax_amount: subPlusEnv || Math.max(0, total - vatAmt),
        vat_amount: vatAmt,
        total_amount: total,
        paid_amount: Math.min(total, paid),
        remaining_debt: Math.max(0, total - paid),
        isB2B,
        paid_voucher_no: inv.paid_voucher_no || '',
        station_code: inv.station_code || 'VP',
      });
    });

    const q = searchTerm.trim().toLowerCase();
    return list
      .filter((r) => {
        if (!q) return true;
        return (
          (r.invoice_no || '').toLowerCase().includes(q) ||
          (r.buyer_name || '').toLowerCase().includes(q) ||
          (r.buyer_tax_code || '').toLowerCase().includes(q) ||
          (r.item_desc || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => (b.invoice_date || '').localeCompare(a.invoice_date || ''));
  }, [salesInvoices, outputInvoices, searchTerm]);

  // Chiết khấu sản lượng / Giảm giá hàng bán (TK 521)
  const discountEntries = useMemo(
    () =>
      (allJournalEntries || []).filter(
        (e) =>
          (e.debit_account || '').startsWith('521') ||
          (e.source_module || '').includes('Chiết khấu sản lượng')
      ),
    [allJournalEntries]
  );

  // Sổ công nợ Phải thu khách hàng B2B (TK 131 / S31-DN)
  const customerLedgerRows = useMemo(() => {
    const { fromDate, toDate } = getMonthDateRange(periodMonth);
    const pMap = computePartnerBalances(fromDate, toDate, openingBalances, allJournalEntries, b2bCustomers);
    return b2bCustomers.map((c) => {
      const name = c.full_name || c.company_name || c.short_name || '';
      const key = c.tax_code || c.partner_code || c.customer_code || name;
      const b = pMap[key] || pMap[name] || Object.values(pMap).find(
        (x) => (x.tax_code && x.tax_code === c.tax_code) || x.partner_name === name
      );
      const openDebit = Number(b?.ar_open_debit ?? c.opening_debit_131 ?? c.opening_debt ?? 0) - Number(b?.ar_open_credit ?? 0);
      const periodDr = Number(b?.ar_period_debit ?? 0);
      const periodCr = Number(b?.ar_period_credit ?? 0);
      const closeDebit = openDebit + periodDr - periodCr;
      return {
        ...c,
        displayName: name,
        code: c.partner_code || c.customer_code || c.tax_code,
        openDebit,
        periodDr,
        periodCr,
        closeDebit,
      };
    });
  }, [periodMonth, openingBalances, allJournalEntries, b2bCustomers]);

  const openCollectModal = (row) => {
    const firstCust = b2bCustomers[0];
    const defaultAmt = row ? Math.max(0, Number(row.remaining_debt || row.total_amount || 0)) : 0;
    const defaultBank = companyBanks[0]?.sub_account || '1121.ACB';
    setCollectError('');
    setCollectModal({
      sales_invoice_id: row?.sales_invoice_id || null,
      invoice_no: row?.invoice_no || '',
      voucher_type: 'BC',
      voucher_date: getTodayVN(),
      partner_id: row?.partner_id || firstCust?.tax_code || firstCust?.partner_code || '',
      partner_name: row?.buyer_name || firstCust?.full_name || firstCust?.company_name || '',
      partner_tax_code: row?.buyer_tax_code || firstCust?.tax_code || '',
      debit_account: defaultBank,
      credit_account: '131',
      amount: defaultAmt,
      reason: row?.invoice_no
        ? `Thu tiền bán hàng B2B theo hóa đơn số ${row.invoice_no} (${row.buyer_name})`
        : 'Thu hồi công nợ khách hàng B2B (TK 131)',
      station_id: row?.station_code || 'VP',
    });
  };

  const handleConfirmCollect = async (e) => {
    e.preventDefault();
    setCollectError('');
    if (!collectModal) return;
    if (!collectModal.partner_name) {
      setCollectError('Vui lòng chọn Khách hàng B2B (TK 131).');
      return;
    }
    const amt = Math.round(Number(collectModal.amount || 0));
    if (amt <= 0) {
      setCollectError('Số tiền thu phải lớn hơn 0.');
      return;
    }
    if (collectModal.voucher_date <= accountingLockDate) {
      setCollectError(`Kỳ kế toán đến ngày ${accountingLockDate} đã khóa sổ.`);
      return;
    }

    setIsCollecting(true);
    try {
      const isCash = collectModal.voucher_type === 'PT' || String(collectModal.debit_account || '').startsWith('1111');
      const res = await createCashOrBankVoucher(
        {
          voucher_type: isCash ? 'PT' : 'BC',
          voucher_date: collectModal.voucher_date,
          partner_id: collectModal.partner_id,
          partner_name: collectModal.partner_name,
          partner_tax_code: collectModal.partner_tax_code,
          debit_account: collectModal.debit_account,
          credit_account: '131',
          amount: amt,
          reason: collectModal.reason,
          station_id: collectModal.station_id || 'VP',
          sales_invoice_id: collectModal.sales_invoice_id || undefined,
          attached_docs_note: collectModal.invoice_no ? `Theo HĐ bán ra số ${collectModal.invoice_no}` : 'Thu hồi công nợ B2B',
        },
        userProfile
      );
      if (!res?.success) {
        setCollectError(res?.error || 'Không thể ghi nhận chứng từ thu tiền.');
        return;
      }
      setCollectModal(null);
      showToast(`Đã lập ${res.voucher_no} thu ${formatVND(amt)} ₫ từ ${collectModal.partner_name}.`);
      if (res.voucher) setPreviewDoc({ voucherData: res.voucher });
    } finally {
      setIsCollecting(false);
    }
  };

  const openDiscount521Modal = () => {
    const firstCust = b2bCustomers[0];
    setDiscountError('');
    setDiscountModal({
      entry_date: getTodayVN(),
      partner_id: firstCust?.tax_code || firstCust?.partner_code || '',
      partner_name: firstCust?.full_name || firstCust?.company_name || '',
      station_code: stations[0]?.station_code || 'HSP-CH01',
      debit_account: '5211',
      amount: 0,
      vat_amount: 0,
      reason: 'Chiết khấu thương mại theo sản lượng tháng cho khách hàng B2B',
    });
  };

  const handleSaveDiscount521 = async (e) => {
    e.preventDefault();
    setDiscountError('');
    if (!discountModal) return;
    if (!discountModal.partner_id) {
      setDiscountError('Bắt buộc chọn Khách hàng B2B (TK 131).');
      return;
    }
    if (discountModal.entry_date <= accountingLockDate) {
      setDiscountError(`Kỳ kế toán đến ngày ${accountingLockDate} đã khóa sổ.`);
      return;
    }
    const baseAmt = Math.round(Number(discountModal.amount || 0));
    const vatAmt = Math.round(Number(discountModal.vat_amount || 0));
    if (!discountModal.debit_account) {
      setDiscountError('Vui lòng chọn Tài khoản Nợ (không tự mặc định 5211).');
      return;
    }
    if (baseAmt <= 0) {
      setDiscountError('Giá trị chiết khấu / giảm giá phải lớn hơn 0.');
      return;
    }

    const lines = [
      {
        description: discountModal.reason,
        debit_account: discountModal.debit_account,
        credit_account: '131',
        partner_id: discountModal.partner_id,
        partner_name: discountModal.partner_name,
        station_code: discountModal.station_code || '',
        amount: baseAmt,
      },
    ];
    if (vatAmt > 0) {
      lines.push({
        description: `Điều chỉnh giảm thuế GTGT đầu ra tương ứng (${discountModal.reason})`,
        debit_account: '33311',
        credit_account: '131',
        partner_id: discountModal.partner_id,
        partner_name: discountModal.partner_name,
        station_code: discountModal.station_code || 'HSP-CH01',
        amount: vatAmt,
      });
    }

    setIsSavingDiscount(true);
    try {
      const res = await addManualVoucherBatch(
        {
          voucher_type: 'NVK',
          entry_date: discountModal.entry_date,
          source_module: 'Giảm giá / Chiết khấu sản lượng (521)',
          reason: discountModal.reason,
          partner_id: discountModal.partner_id,
          partner_name: discountModal.partner_name,
          station_code: discountModal.station_code || 'HSP-CH01',
          lines,
        },
        userProfile
      );
      if (!res?.success) {
        setDiscountError(res?.error || 'Không thể lập chứng từ chiết khấu 521.');
        return;
      }
      setDiscountModal(null);
      showToast(`Đã lập ${res.voucher_no} ghi nhận chiết khấu sản lượng ${formatVND(baseAmt + vatAmt)} ₫.`);
      if (res.voucher) setPreviewDoc({ voucherData: res.voucher });
    } finally {
      setIsSavingDiscount(false);
    }
  };

  const openPrintPXK = (row) => {
    const printItems =
      Array.isArray(row.line_items) && row.line_items.length > 0
        ? row.line_items.map((it) => ({
            item_code: it.item_code || '',
            item_name: it.item_name,
            unit: it.unit || 'Lít',
            doc_qty: it.doc_qty || 1,
            actual_qty: it.actual_qty || it.doc_qty || 1,
            unit_price: it.unit_price || 0,
            amount: it.amount || 0,
          }))
        : [
            {
              item_name: row.item_desc,
              unit: row.quantity > 0 ? 'Lít' : 'Lần',
              doc_qty: row.quantity || 1,
              actual_qty: row.quantity || 1,
              unit_price: row.unit_price || row.pre_tax_amount || row.total_amount,
              amount: row.pre_tax_amount || row.total_amount,
            },
          ];

    setPreviewDoc({
      voucherData: {
        voucher_no: `PXK-${String(row.invoice_no || '001').slice(-6)}`,
        voucher_type: 'PXK',
        voucher_date: row.invoice_date || getTodayVN(),
        station_id: row.station_code || 'HSP-CH01',
        partner_name: row.buyer_name,
        partner_tax_code: row.buyer_tax_code,
        reason: row.item_desc,
        debit_account: '131',
        credit_account: '5111',
        amount: row.pre_tax_amount || row.total_amount,
        source_ref_id: `HĐĐT ${row.invoice_symbol ? `${row.invoice_symbol}/` : ''}${row.invoice_no}`,
        items: printItems,
      },
    });
  };

  const openPrintBBDCCN = (cust) => {
    if (!cust) return;
    setPreviewDoc({
      voucherData: {
        voucher_no: `BBDCCN-131-${periodMonth.replace('-', '')}`,
        voucher_type: 'BBDCCN',
        voucher_date: getTodayVN(),
        account_code: '131',
        period_label: `Tháng ${periodMonth.split('-')[1]}/${periodMonth.split('-')[0]}`,
        partner_name: cust.displayName,
        partner_tax_code: cust.tax_code,
        opening_balance: cust.openDebit,
        period_increase: cust.periodDr,
        period_decrease: cust.periodCr,
        amount: Math.max(0, cust.closeDebit),
        reason: `Hai bên cùng thống nhất đối chiếu công nợ phải thu B2B (TK 131) kỳ ${periodMonth} theo bảng kê giao nhận xăng dầu qua trụ bơm.`,
      },
    });
  };

  if (!isAuthorized) {
    return (
      <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] border border-[var(--flame)]/30 p-8 text-center max-w-lg mx-auto my-12">
        <div className="w-12 h-12 bg-[var(--flame-soft)] text-[var(--flame)] rounded-[var(--radius-md)] flex items-center justify-center mx-auto mb-4 text-2xl">
          <i className="ph ph-shield-warning" />
        </div>
        <h2 className="text-lg font-semibold text-[var(--ink)] mb-2">403 — Phân quyền hạn chế</h2>
        <p className="text-xs text-[var(--ink-2)] mb-5 leading-relaxed">
          Phân hệ <span className="font-semibold text-[var(--ink)]">Bán hàng & Công nợ 131</span> chỉ mở cho Ban Giám đốc, Kế toán và Bộ phận Kinh doanh (B2B).
        </p>
        <Button
          type="button"
          variant="primary"
          onClick={() => setActiveTab?.('dashboard')}
        >
          Quay lại Tổng quan
        </Button>
      </div>
    );
  }

  const tabs = [
    { id: 'process', label: 'Quy trình', icon: 'ph ph-flow-arrow' },
    { id: 'b2b_prices', label: 'Hợp đồng B2B & Bảng giá', icon: 'ph ph-address-book', badge: b2bCustomers.length },
    { id: 'sales_revenue', label: 'Doanh thu (M16 & M-Invoice)', icon: 'ph ph-receipt', badge: salesRows.length },
    { id: 'discounts_521', label: 'Chiết khấu sản lượng (521)', icon: 'ph ph-percent', badge: discountEntries.length },
    { id: 'receivable_131', label: 'Thu tiền & Công nợ (131)', icon: 'ph ph-credit-card' },
  ];

  const flowNodes = [
    {
      id: 'b2b_contracts',
      label: 'Hợp đồng B2B & Bảng giá',
      sublabel: 'Hạn mức công nợ & giá bán lẻ theo vùng',
      icon: 'ph ph-handshake',
      accentClass: 'bg-[var(--teal-soft)] text-[var(--teal)]',
      menuItems: [
        { id: 'view_b2b', label: 'Danh sách Khách hàng & Bảng giá vùng', icon: 'ph ph-address-book', onClick: () => setHubTab('b2b_prices') },
        { id: 'go_dir', label: 'Mở Hồ sơ Khách hàng B2B', icon: 'ph ph-users', onClick: () => setActiveTab?.('customer_directory') },
        { id: 'go_price', label: 'Mở Điều hành giá bán lẻ', icon: 'ph ph-gas-pump', onClick: () => setActiveTab?.('prices') },
      ],
    },
    {
      id: 'revenue_rec',
      label: 'Ghi nhận Doanh thu (M16 & M-Invoice)',
      sublabel: 'Hóa đơn bán ra & sản lượng ca trực',
      icon: 'ph ph-receipt',
      accentClass: 'bg-[var(--ok-soft)] text-[var(--ok)]',
      menuItems: [
        { id: 'rev_minv', label: 'Bảng kê Hóa đơn bán ra (M-Invoice)', badge: '5111', icon: 'ph ph-file-text', onClick: () => setHubTab('sales_revenue') },
        ...(!isSalesRole
          ? [{ id: 'rev_m16', label: 'Mở Chốt ca M16 tại trạm', badge: 'M16', icon: 'ph ph-vault', onClick: () => setActiveTab?.('shifts') }]
          : []),
      ],
    },
    {
      id: 'discount_521',
      label: 'Giảm giá / Chiết khấu sản lượng (521)',
      sublabel: 'Hạch toán Nợ 5211 / Có 131',
      icon: 'ph ph-percent',
      accentClass: 'bg-[var(--fuel-soft)] text-[var(--fuel)]',
      onClick: openDiscount521Modal,
    },
    {
      id: 'collect_131',
      label: 'Thu tiền theo hóa đơn (131)',
      sublabel: 'Lập Phiếu Thu / Giấy Báo Có Nợ 1121|1111 / Có 131',
      icon: 'ph ph-hand-coins',
      accentClass: 'bg-[var(--teal-soft)] text-[var(--teal)]',
      onClick: () => setHubTab('receivable_131'),
    },
  ];

  const quickReports = [
    { id: 'sr_inv', label: 'Bảng kê Hóa đơn bán ra M-Invoice', code: '5111', icon: 'ph ph-receipt', onClick: () => setHubTab('sales_revenue') },
    { id: 'sr_131', label: 'Sổ Chi tiết Công nợ Phải thu (S31-DN)', code: '131', icon: 'ph ph-users-three', onClick: () => setHubTab('receivable_131') },
    { id: 'sr_bbdcnn', label: 'In Biên bản Đối chiếu Công nợ B2B', code: 'BBĐCCN', icon: 'ph ph-printer', onClick: () => { const topC = customerLedgerRows[0]; if (topC) openPrintBBDCCN(topC); else setHubTab('receivable_131'); } },
    { id: 'sr_prices', label: 'Bảng giá bán lẻ theo trạm', code: 'NĐ80', icon: 'ph ph-tag', onClick: () => setHubTab('b2b_prices') },
  ];

  const bottomShortcuts = [
    { id: 'ss_cust', label: 'Khách hàng B2B', icon: 'ph ph-address-book', onClick: () => setActiveTab?.('customer_directory') },
    { id: 'ss_cred', label: 'Công nợ B2B', icon: 'ph ph-credit-card', onClick: () => setActiveTab?.('credits') },
    { id: 'ss_price', label: 'Điều hành giá', icon: 'ph ph-gas-pump', onClick: () => setActiveTab?.('prices') },
    { id: 'ss_tpl', label: 'Chứng từ & In ấn', icon: 'ph ph-printer', onClick: () => setActiveTab?.('voucher_templates') },
    ...(!isSalesRole
      ? [{ id: 'ss_led', label: 'Sổ sách & HĐĐT', icon: 'ph ph-file-xls', onClick: () => setActiveTab?.('ledgers_tax') }]
      : []),
  ];

  return (
    <div className="space-y-4">
      {toastMsg && (
        <div
          className={`px-4 py-3 rounded-[var(--radius-md)] text-xs font-medium flex items-center justify-between border ${
            toastMsg.tone === 'error'
              ? 'bg-[var(--flame-soft)] text-[var(--flame)] border-[var(--flame)]/25'
              : 'bg-[var(--ok-soft)] text-[var(--ok)] border-[var(--ok)]/25'
          }`}
        >
          <span>{toastMsg.text}</span>
          <button type="button" onClick={() => setToastMsg(null)} className="ml-3 opacity-70 hover:opacity-100 cursor-pointer">
            <i className="ph ph-x" />
          </button>
        </div>
      )}

      <ErpProcessHub
        title="Bán hàng & Công nợ khách hàng"
        headerBadge={
          <Badge tone="neutral" variant="outline">
            {isSalesRole
              ? 'Chế độ Kinh doanh (Đã ẩn giá vốn)'
              : accountingLockDate
                ? `Khóa sổ đến: ${accountingLockDate}`
                : 'Chưa khóa sổ'}
          </Badge>
        }
        headerRight={
          <div className="flex items-center gap-2">
            <input
              type="month"
              value={periodMonth}
              onChange={(e) => setPeriodMonth(e.target.value)}
              className="erp-input w-40"
            />
            <Button
              type="button"
              variant="primary"
              onClick={() => openCollectModal(null)}
            >
              <i className="ph ph-plus" />
              <span>Thu tiền B2B (PT/BC)</span>
            </Button>
          </div>
        }
        tabs={tabs}
        activeTab={hubTab}
        onTabChange={setHubTab}
        flowNodes={flowNodes}
        quickReports={quickReports}
        bottomShortcuts={bottomShortcuts}
      >
        {hubTab === 'b2b_prices' && (
          <div className="space-y-4">
            <DataTableShell title="Bảng giá bán lẻ đang niêm yết theo trạm">
              <div className="overflow-x-auto">
                <table className="erp-table w-full text-left border-collapse">
                  <thead>
                    <tr>
                      <th className="py-2 px-3">Mã trạm</th>
                      <th className="py-2 px-3">Tên cửa hàng</th>
                      <th className="py-2 px-3 text-center">Vùng</th>
                      <th className="py-2 px-3 text-right">Xăng E10 RON 95-III</th>
                      <th className="py-2 px-3 text-right">Xăng E10 RON 95-V</th>
                      <th className="py-2 px-3 text-right">DO 0,05S-II</th>
                      <th className="py-2 px-3 text-right">DO 0,001S-V</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stationPriceRows.map((st) => (
                      <tr key={st.station_code}>
                        <td className="py-2.5 px-3 erp-mono font-semibold text-[var(--teal)]">{st.station_code}</td>
                        <td className="py-2.5 px-3 font-medium text-[var(--ink)]">{st.station_name}</td>
                        <td className="py-2.5 px-3 text-center text-[var(--ink-2)]">Vùng {st.region_zone}</td>
                        <td className="py-2.5 px-3 text-right erp-mono font-semibold tabular-nums">{st.RON95_III > 0 ? `${formatVND(st.RON95_III)} ₫` : '—'}</td>
                        <td className="py-2.5 px-3 text-right erp-mono font-semibold tabular-nums">{st.RON95_V > 0 ? `${formatVND(st.RON95_V)} ₫` : '—'}</td>
                        <td className="py-2.5 px-3 text-right erp-mono font-semibold tabular-nums">{st.DO_005S > 0 ? `${formatVND(st.DO_005S)} ₫` : '—'}</td>
                        <td className="py-2.5 px-3 text-right erp-mono font-semibold tabular-nums">{st.DO_0001S > 0 ? `${formatVND(st.DO_0001S)} ₫` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </DataTableShell>

            <DataTableShell title={`Hợp đồng & hạn mức Khách hàng B2B (${b2bCustomers.length})`}>
              <div className="overflow-x-auto">
                <table className="erp-table w-full text-left border-collapse">
                  <thead>
                    <tr>
                      <th className="py-2 px-3">Mã KH</th>
                      <th className="py-2 px-3">Tên doanh nghiệp / Hợp đồng</th>
                      <th className="py-2 px-3">MST</th>
                      <th className="py-2 px-3">Biển số xe đăng ký</th>
                      <th className="py-2 px-3 text-right">Hạn mức công nợ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {b2bCustomers.map((c) => (
                      <tr key={c.id || c.partner_code || c.customer_code}>
                        <td className="py-2.5 px-3 erp-mono font-semibold text-[var(--ink-2)]">{c.partner_code || c.customer_code}</td>
                        <td className="py-2.5 px-3 font-medium text-[var(--ink)]">{c.full_name || c.company_name}</td>
                        <td className="py-2.5 px-3 erp-mono text-[var(--mute)]">{c.tax_code || '—'}</td>
                        <td className="py-2.5 px-3 text-[var(--ink-2)]">{c.allowed_plates || '—'}</td>
                        <td className="py-2.5 px-3 text-right erp-mono font-semibold tabular-nums">{formatVND(c.credit_limit || 0)} ₫</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </DataTableShell>
          </div>
        )}

        {hubTab === 'sales_revenue' && (
          <DataTableShell
            title="Hóa đơn bán ra (M-Invoice) & Doanh thu Trạm M16"
            right={
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    try {
                      window.sessionStorage?.setItem('hsp_pending_ledger_subtab', 'GDT_HUB');
                    } catch { /* ignore */ }
                    setActiveTab?.('ledgers_tax');
                  }}
                >
                  <i className="ph ph-cloud-arrow-down mr-1" />
                  Mở Kho HĐĐT
                </Button>
                <div className="relative flex-1 sm:w-64">
                  <i className="ph ph-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-[var(--mute)] text-sm pointer-events-none"></i>
                  <input
                    type="text"
                    placeholder="Tìm số HĐ, khách hàng, MST..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="erp-input erp-input-search w-full !pl-9"
                  />
                </div>
              </div>
            }
          >
            <div className="px-4 py-2 border-b border-[var(--line)] bg-[var(--surface-muted)] text-[11px] text-[var(--ink-2)]">
              Tổng sản lượng M16 trong kỳ: {(shiftLogs || []).length} ca trực • Bấm “Thu tiền hóa đơn này” cho hóa đơn B2B hoặc mở Kho HĐĐT để ghép bán lẻ Ca M16
            </div>

            <div className="overflow-x-auto">
              <table className="erp-table w-full text-left border-collapse">
                <thead>
                  <tr>
                    <th className="py-2 px-3">Ngày HĐ</th>
                    <th className="py-2 px-3">Số HĐ / M16</th>
                    <th className="py-2 px-3">Khách hàng</th>
                    <th className="py-2 px-3 text-right">Doanh thu (5111)</th>
                    <th className="py-2 px-3 text-right">Tổng thanh toán</th>
                    <th className="py-2 px-3 text-right">Còn phải thu</th>
                    <th className="py-2 px-3 text-right">Thao tác 1 chạm</th>
                  </tr>
                </thead>
                <tbody>
                  {salesRows.map((r) => (
                    <tr key={r.rowKey}>
                      <td className="py-2.5 px-3 erp-mono whitespace-nowrap text-[var(--ink-2)] tabular-nums">{formatDateVN(r.invoice_date)}</td>
                      <td className="py-2.5 px-3">
                        <div className="erp-mono font-semibold text-[var(--ink)]">{r.invoice_no}</div>
                        {r.is_retail_m16_matched ? (
                          <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-100 text-blue-700">Đã ghép M16</span>
                        ) : r.posted_to_ledger ? (
                          <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-700">Đã ghi sổ</span>
                        ) : null}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-[var(--ink)] line-clamp-1">{r.buyer_name}</div>
                        <div className="text-[11px] text-[var(--mute)] line-clamp-1">{r.item_desc}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right erp-mono tabular-nums text-[var(--ink-2)]">{formatVND(r.pre_tax_amount)} ₫</td>
                      <td className="py-2.5 px-3 text-right erp-mono font-semibold tabular-nums text-[var(--ink)]">{formatVND(r.total_amount)} ₫</td>
                      <td className="py-2.5 px-3 text-right erp-mono font-semibold tabular-nums">
                        {r.remaining_debt > 0 ? (
                          <span className="text-[var(--fuel)]">{formatVND(r.remaining_debt)} ₫</span>
                        ) : (
                          <Badge tone="ok" variant="soft">{r.isB2B ? 'Đã thu' : 'Thu tại trạm'}</Badge>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1.5">
                        {r.isB2B && r.remaining_debt > 0 && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => openCollectModal(r)}
                            className="!border-[var(--teal)] !text-[var(--teal)]"
                          >
                            Thu tiền hóa đơn này
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => openPrintPXK(r)}
                        >
                          In PXK
                        </Button>
                      </td>
                    </tr>
                  ))}
                  {salesRows.length === 0 && (
                    <tr>
                      <td colSpan={7}>
                        <EmptyState
                          icon="ph-receipt"
                          title="Chưa có hóa đơn bán ra phù hợp"
                          description="Thay đổi từ khóa tìm kiếm hoặc kiểm tra đồng bộ hóa đơn bán ra từ M-Invoice."
                        />
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </DataTableShell>
        )}

        {hubTab === 'discounts_521' && (
          <DataTableShell
            title="Chiết khấu thương mại / Giảm giá sản lượng (TK 5211)"
            right={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={openDiscount521Modal}
                className="!border-[var(--fuel)]/40 !text-[var(--fuel)]"
              >
                <i className="ph ph-plus"></i>
                <span>Lập Chiết khấu 521</span>
              </Button>
            }
          >
            <div className="px-4 py-2 border-b border-[var(--line)] bg-[var(--surface-muted)] text-[11px] text-[var(--ink-2)]">
              Ghi giảm trực tiếp doanh thu và công nợ khách hàng B2B cuối tháng
            </div>

            <div className="overflow-x-auto">
              <table className="erp-table w-full text-left border-collapse">
                <thead>
                  <tr>
                    <th className="py-2 px-3">Ngày CT</th>
                    <th className="py-2 px-3">Số CT</th>
                    <th className="py-2 px-3">Khách hàng B2B</th>
                    <th className="py-2 px-3">Nội dung</th>
                    <th className="py-2 px-3">Nợ / Có</th>
                    <th className="py-2 px-3 text-right">Số tiền</th>
                    <th className="py-2 px-3 text-right">In A4</th>
                  </tr>
                </thead>
                <tbody>
                  {discountEntries.map((e) => (
                    <tr key={e.id}>
                      <td className="py-2.5 px-3 erp-mono tabular-nums text-[var(--ink-2)]">{formatDateVN(e.entry_date)}</td>
                      <td className="py-2.5 px-3 erp-mono font-semibold text-[var(--ink)]">{e.voucher_no}</td>
                      <td className="py-2.5 px-3 text-[var(--ink)]">{e.partner_name || '—'}</td>
                      <td className="py-2.5 px-3 text-[var(--ink-2)]">{e.description}</td>
                      <td className="py-2.5 px-3 erp-mono text-[var(--ink-2)]">{e.debit_account} / {e.credit_account}</td>
                      <td className="py-2.5 px-3 text-right erp-mono font-semibold text-[var(--ink)] tabular-nums">{formatVND(e.amount)} ₫</td>
                      <td className="py-2.5 px-3 text-right">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => setPreviewDoc({ voucherNo: e.voucher_no })}
                        >
                          In NVK
                        </Button>
                      </td>
                    </tr>
                  ))}
                  {discountEntries.length === 0 && (
                    <tr>
                      <td colSpan={7}>
                        <EmptyState
                          icon="ph-percent"
                          title="Chưa phát sinh chứng từ chiết khấu sản lượng 521"
                          description="Nhấn Lập Chiết khấu 521 để ghi nhận giảm giá sản lượng cuối kỳ cho khách hàng B2B."
                        />
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </DataTableShell>
        )}

        {hubTab === 'receivable_131' && (
          <DataTableShell
            title={`Sổ chi tiết công nợ phải thu Khách hàng B2B (TK 131 — ${periodMonth})`}
            right={<Badge tone="neutral" variant="outline">Mẫu S31-DN</Badge>}
          >
            <div className="px-4 py-2 border-b border-[var(--line)] bg-[var(--surface-muted)] text-[11px] text-[var(--ink-2)]">
              Bấm “Thu tiền” để lập Phiếu Thu / Báo Có Nợ 1121|1111 / Có 131 hoặc In Biên bản Đối chiếu Công nợ
            </div>

            <div className="overflow-x-auto">
              <table className="erp-table w-full text-left border-collapse">
                <thead>
                  <tr>
                    <th className="py-2 px-3">Mã KH</th>
                    <th className="py-2 px-3">Khách hàng B2B</th>
                    <th className="py-2 px-3 text-right">Dư Nợ đầu kỳ</th>
                    <th className="py-2 px-3 text-right">Mua hàng (Nợ 131)</th>
                    <th className="py-2 px-3 text-right">Đã thu (Có 131)</th>
                    <th className="py-2 px-3 text-right">Còn phải thu</th>
                    <th className="py-2 px-3 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {customerLedgerRows.map((c) => (
                    <tr key={c.id || c.code}>
                      <td className="py-2.5 px-3 erp-mono font-semibold text-[var(--ink-2)]">{c.code}</td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-[var(--ink)]">{c.displayName}</div>
                        <div className="text-[11px] erp-mono text-[var(--mute)]">MST: {c.tax_code || '—'}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right erp-mono tabular-nums text-[var(--ink-2)]">{formatVND(c.openDebit)} ₫</td>
                      <td className="py-2.5 px-3 text-right erp-mono tabular-nums text-[var(--teal)]">{formatVND(c.periodDr)} ₫</td>
                      <td className="py-2.5 px-3 text-right erp-mono tabular-nums text-[var(--ok)]">{formatVND(c.periodCr)} ₫</td>
                      <td className="py-2.5 px-3 text-right erp-mono font-semibold tabular-nums text-[var(--fuel)]">{formatVND(c.closeDebit)} ₫</td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1.5">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            openCollectModal({
                              buyer_name: c.displayName,
                              buyer_tax_code: c.tax_code,
                              partner_id: c.tax_code || c.code || c.displayName,
                              remaining_debt: Math.max(0, c.closeDebit),
                              station_code: 'VP',
                            })
                          }
                          className="!border-[var(--teal)] !text-[var(--teal)]"
                        >
                          Thu tiền
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => openPrintBBDCCN(c)}
                        >
                          In BBĐCCN
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </DataTableShell>
        )}
      </ErpProcessHub>

      {/* MODAL THU TIỀN HÓA ĐƠN B2B (PT / BC -> CÓ 131) */}
      {collectModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#12232B]/40 p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] max-w-lg w-full border border-[var(--line)] overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--surface)]">
              <div>
                <h3 className="text-[15px] font-semibold text-[var(--ink)]">Thu tiền Khách hàng B2B (Có 131)</h3>
                <p className="text-[11px] text-[var(--ink-2)] mt-0.5">Sinh Phiếu Thu (01-TT) hoặc Giấy Báo Có NH (01-NH) chuẩn TT99</p>
              </div>
              <button
                type="button"
                onClick={() => setCollectModal(null)}
                className="w-8 h-8 rounded-[var(--radius-sm)] text-[var(--ink-2)] hover:bg-[var(--surface-muted)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-base" />
              </button>
            </div>
            <form onSubmit={handleConfirmCollect} className="p-5 space-y-4 text-xs">
              {collectError && (
                <div className="p-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-[var(--flame)] font-medium">{collectError}</div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Ngày chứng từ *</label>
                  <input
                    type="date"
                    required
                    value={collectModal.voucher_date}
                    onChange={(e) => setCollectModal({ ...collectModal, voucher_date: e.target.value })}
                    className="erp-input w-full"
                  />
                </div>
                <div>
                  <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Tài khoản nhận tiền (TK Nợ) *</label>
                  <select
                    value={collectModal.debit_account}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCollectModal({
                        ...collectModal,
                        debit_account: val,
                        voucher_type: val.startsWith('1111') ? 'PT' : 'BC',
                      });
                    }}
                    className="erp-input w-full erp-mono font-medium"
                  >
                    {companyBanks.map((b) => (
                      <option key={b.sub_account} value={b.sub_account}>
                        {b.sub_account} — {b.bank_name} (Báo Có)
                      </option>
                    ))}
                    <option value="1111-VP">1111-VP — Quỹ Tiền mặt VP (Phiếu Thu)</option>
                    {stations.map((s) => {
                      const code = `1111-${(s.station_code || `CH0${s.id}`).replace('HSP-', '')}`;
                      return (
                        <option key={code} value={code}>
                          {code} — Két {s.station_code} (Phiếu Thu)
                        </option>
                      );
                    })}
                  </select>
                </div>
              </div>
              <div>
                <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Khách hàng B2B (TK Có 131) *</label>
                <select
                  value={collectModal.partner_name}
                  onChange={(e) => {
                    const matched = b2bCustomers.find((c) => (c.full_name || c.company_name) === e.target.value);
                    setCollectModal({
                      ...collectModal,
                      partner_name: e.target.value,
                      partner_id: matched?.tax_code || matched?.partner_code || matched?.customer_code || e.target.value,
                      partner_tax_code: matched?.tax_code || '',
                    });
                  }}
                  className="erp-input w-full"
                >
                  {collectModal.partner_name && !b2bCustomers.some((c) => (c.full_name || c.company_name) === collectModal.partner_name) && (
                    <option value={collectModal.partner_name}>{collectModal.partner_name}</option>
                  )}
                  {b2bCustomers.map((c) => {
                    const nm = c.full_name || c.company_name || c.short_name;
                    return (
                      <option key={c.id || nm} value={nm}>
                        {nm}
                      </option>
                    );
                  })}
                </select>
              </div>
              <div>
                <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Số tiền thu (VNĐ) *</label>
                <CurrencyInput
                  required
                  value={collectModal.amount}
                  onChange={(val) => setCollectModal({ ...collectModal, amount: val })}
                />
              </div>
              <div>
                <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Nội dung thu tiền</label>
                <input
                  type="text"
                  required
                  value={collectModal.reason}
                  onChange={(e) => setCollectModal({ ...collectModal, reason: e.target.value })}
                  className="erp-input w-full"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-[var(--line)]">
                <Button type="button" variant="secondary" size="lg" onClick={() => setCollectModal(null)}>
                  Hủy
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  disabled={isCollecting}
                >
                  {isCollecting ? 'Đang ghi sổ...' : `Lưu & In ${collectModal.debit_account.startsWith('1111') ? 'Phiếu thu' : 'Báo Có'}`}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL CHIẾT KHẤU SẢN LƯỢNG / GIẢM GIÁ HÀNG BÁN (521) */}
      {discountModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#12232B]/40 p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] max-w-lg w-full border border-[var(--line)] overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--surface)]">
              <div>
                <h3 className="text-[15px] font-semibold text-[var(--ink)]">Lập Chiết khấu sản lượng / Giảm giá hàng bán (521)</h3>
                <p className="text-[11px] text-[var(--ink-2)] mt-0.5">Hạch toán Nợ 5211 / Có 131 (+ điều chỉnh VAT 33311 nếu có)</p>
              </div>
              <button
                type="button"
                onClick={() => setDiscountModal(null)}
                className="w-8 h-8 rounded-[var(--radius-sm)] text-[var(--ink-2)] hover:bg-[var(--surface-muted)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-base" />
              </button>
            </div>
            <form onSubmit={handleSaveDiscount521} className="p-5 space-y-4 text-xs">
              {discountError && (
                <div className="p-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-[var(--flame)] font-medium">{discountError}</div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Ngày chứng từ *</label>
                  <input
                    type="date"
                    required
                    value={discountModal.entry_date}
                    onChange={(e) => setDiscountModal({ ...discountModal, entry_date: e.target.value })}
                    className="erp-input w-full"
                  />
                </div>
                <div>
                  <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Trạm bán hàng *</label>
                  <select
                    value={discountModal.station_code}
                    onChange={(e) => setDiscountModal({ ...discountModal, station_code: e.target.value })}
                    className="erp-input w-full"
                  >
                    <option value="VP">Khối Văn phòng</option>
                    {stations.map((s) => (
                      <option key={s.id} value={s.station_code}>
                        {s.station_code}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Khách hàng B2B (TK Có 131) *</label>
                <select
                  value={discountModal.partner_name}
                  onChange={(e) => {
                    const matched = b2bCustomers.find((c) => (c.full_name || c.company_name) === e.target.value);
                    setDiscountModal({
                      ...discountModal,
                      partner_name: e.target.value,
                      partner_id: matched?.tax_code || matched?.partner_code || matched?.customer_code || e.target.value,
                    });
                  }}
                  className="erp-input w-full"
                >
                  {b2bCustomers.map((c) => {
                    const nm = c.full_name || c.company_name || c.short_name;
                    return (
                      <option key={c.id || nm} value={nm}>
                        {nm}
                      </option>
                    );
                  })}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Tiền chiết khấu (chưa VAT) *</label>
                  <CurrencyInput
                    required
                    value={discountModal.amount}
                    onChange={(val) => setDiscountModal({ ...discountModal, amount: val })}
                  />
                </div>
                <div>
                  <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Thuế GTGT điều chỉnh (33311)</label>
                  <CurrencyInput
                    value={discountModal.vat_amount}
                    onChange={(val) => setDiscountModal({ ...discountModal, vat_amount: val })}
                  />
                </div>
              </div>
              <div>
                <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Diễn giải chiết khấu *</label>
                <input
                  type="text"
                  required
                  value={discountModal.reason}
                  onChange={(e) => setDiscountModal({ ...discountModal, reason: e.target.value })}
                  className="erp-input w-full"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-[var(--line)]">
                <Button type="button" variant="secondary" size="lg" onClick={() => setDiscountModal(null)}>
                  Hủy
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  disabled={isSavingDiscount}
                >
                  {isSavingDiscount ? 'Đang lưu...' : 'Lưu chứng từ NVK 521'}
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
          voucherNo={previewDoc.voucherNo}
          voucherData={previewDoc.voucherData}
        />
      )}
    </div>
  );
}
