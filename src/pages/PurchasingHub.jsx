import React, { useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import ErpProcessHub from '../components/ErpProcessHub';
import CurrencyInput from '../components/CurrencyInput';
import VoucherPreviewModal from '../components/VoucherPreviewModal';
import FuelProcurementTab from '../components/FuelProcurementTab';
import ProcurementPrintModal from '../components/ProcurementPrintTemplates';
import { createPaymentRequestLinkedRemote } from '../services/fuelProcurementService';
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

export default function PurchasingHub({ setActiveTab }) {
  const { userProfile } = useAuth();
  const roleCode = userProfile?.role_code || 'SALES';
  const {
    purchaseInvoices = [],
    xmlInputInvoices = [],
    inventoryBatches = [],
    tankDeliveries = [],
    partners = [],
    allJournalEntries = [],
    openingBalances = {},
    bankAccounts = [],
    stations = [],
    accountingLockDate = '',
    safeSystemConfig,
    systemConfig,
    createCashOrBankVoucher,
    addManualVoucherBatch,
    refreshStationOperations,
  } = useData();

  const isAuthorized = roleCode === 'DIRECTOR' || roleCode === 'ACCOUNTANT';
  const nonCashThreshold = Number(
    safeSystemConfig?.accountingTax?.nonCashPaymentThreshold ||
    systemConfig?.accountingTax?.nonCashPaymentThreshold ||
    5000000
  );

  const [hubTab, setHubTab] = useState('process');
  const [periodMonth, setPeriodMonth] = useState(() => getCurrentMonthVN());
  const [xmlCategoryFilter, setXmlCategoryFilter] = useState('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [toastMsg, setToastMsg] = useState(null);

  // Modal trả tiền hóa đơn NCC (1 chạm -> UNC / Phiếu Chi)
  const [payModal, setPayModal] = useState(null);
  const [payError, setPayError] = useState('');
  const [isPaying, setIsPaying] = useState(false);

  // Modal Giảm giá / Trả lại hàng mua (Nợ 331 / Có 1561/1562)
  const [returnModal, setReturnModal] = useState(null);
  const [returnError, setReturnError] = useState('');
  const [isSavingReturn, setIsSavingReturn] = useState(false);

  // Modal in A4 dùng chung (UNC, PC, PNK, NVK, BBDCCN)
  const [previewDoc, setPreviewDoc] = useState(null);

  // Chọn nhiều hóa đơn đầu vào (331) để tạo 1 Đề nghị thanh toán (ĐNTT)
  const [selectedInvKeys, setSelectedInvKeys] = useState([]);
  const [dnttPrintRecord, setDnttPrintRecord] = useState(null);
  const [isCreatingInvDntt, setIsCreatingInvDntt] = useState(false);

  const handleCreateDnttFromInvoices = async () => {
    const picked = filteredPurchaseRows.filter((r) => selectedInvKeys.includes(r.rowKey));
    if (picked.length === 0 || isCreatingInvDntt) return;

    const firstSupplier = String(picked[0].seller_name || '').trim();
    const mixedSuppliers = picked.some(
      (r) => String(r.seller_name || '').trim().toUpperCase() !== firstSupplier.toUpperCase()
    );
    if (mixedSuppliers) {
      showToast('Vui lòng chỉ chọn các hóa đơn của cùng 1 Nhà cung cấp để lập chung 1 Đề nghị thanh toán.', 'error');
      return;
    }

    const totalAmt = picked.reduce(
      (s, r) => s + Math.round(Number(r.remaining_debt > 0 ? r.remaining_debt : r.total_amount || 0)),
      0
    );
    if (totalAmt <= 0) {
      showToast('Tổng số tiền thanh toán của các hóa đơn đã chọn phải > 0 đ.', 'error');
      return;
    }

    const partnerRec = (partners || []).find(
      (p) =>
        (picked[0].seller_tax_code && String(p.tax_code || '').trim() === String(picked[0].seller_tax_code).trim()) ||
        String(p.partner_name || p.name || '').trim().toUpperCase() === firstSupplier.toUpperCase()
    );

    const invNosText = picked.map((r) => r.invoice_no).join(', ');
    setIsCreatingInvDntt(true);
    try {
      const res = await createPaymentRequestLinkedRemote({
        companyId: userProfile?.company_id || null,
        stationId: null,
        partnerId: partnerRec?.id || null,
        title: `Thanh toán ${picked.length} hóa đơn mua vào (${invNosText}) — ${firstSupplier}`,
        beneficiaryInfo: firstSupplier,
        beneficiaryBankAccount: partnerRec?.bank_account_no || partnerRec?.bank_account || '',
        beneficiaryBankName: partnerRec?.bank_name || '',
        reason: `Đề nghị thanh toán công nợ hóa đơn GTGT đầu vào số: ${invNosText} cho ${firstSupplier}`,
        amount: totalAmt,
        dueDate: getTodayVN(),
        paymentMethod: totalAmt >= nonCashThreshold ? 'BANK_TRANSFER' : 'CASH',
        linkedInvoiceIds: picked.map((r) => ({
          id: r.purchase_invoice_id || r.rowKey,
          invoice_no: r.invoice_no,
          invoice_date: r.invoice_date,
          amount: Math.round(Number(r.remaining_debt > 0 ? r.remaining_debt : r.total_amount || 0)),
        })),
        paymentLineItems: picked.map((r) => ({
          label: `HĐ số ${r.invoice_no} (${formatDateVN(r.invoice_date)}) — ${r.item_desc}`,
          meta: `TK ${r.target_account || '331'}`,
          amount: Math.round(Number(r.remaining_debt > 0 ? r.remaining_debt : r.total_amount || 0)),
        })),
        user: userProfile,
      });

      if (res.error || !res.data) {
        showToast(`Không thể tạo Đề nghị thanh toán: ${res.error || 'Lỗi không xác định'}`, 'error');
        return;
      }
      setSelectedInvKeys([]);
      if (typeof refreshStationOperations === 'function') {
        await refreshStationOperations({ silent: true });
      }
      showToast(`Đã tạo Đề nghị thanh toán ${res.data.request_code} cho ${picked.length} hóa đơn và đẩy sang Đề nghị Chi.`);
      setDnttPrintRecord(res.data);
    } finally {
      setIsCreatingInvDntt(false);
    }
  };

  const suppliers = useMemo(
    () => (partners || []).filter((p) => p.partner_type === 'SUPPLIER' || p.partner_type === 'BOTH' || p.is_supplier),
    [partners]
  );

  const companyBanks = useMemo(() => {
    return (bankAccounts || []).filter((b) => b.sub_account);
  }, [bankAccounts]);

  const showToast = (text, tone = 'success') => {
    setToastMsg({ text, tone });
    setTimeout(() => setToastMsg(null), 5000);
  };

  // Gộp danh sách chứng từ mua hàng (XML + PurchaseInvoices) kèm loại TK (1561 / 1562 / 64x) & trạng thái công nợ
  const purchaseRows = useMemo(() => {
    const voucherDebitMap = new Map();
    (allJournalEntries || []).forEach((je) => {
      if (!je?.voucher_id) return;
      const dr = String(je.debit_account || '').trim();
      if (!dr || dr.startsWith('133')) return;
      if (!voucherDebitMap.has(String(je.voucher_id))) {
        voucherDebitMap.set(String(je.voucher_id), dr);
      }
    });

    const map = new Map();
    (purchaseInvoices || []).forEach((inv) => {
      const invStatus = String(inv.status || '').toUpperCase();
      if (invStatus === 'REVERSED' || invStatus === 'VOIDED') return;
      const invNo = inv.invoice_no || inv.invoice_number || String(inv.id);
      const subPlusEnv = Math.round(
        Number(inv.subtotal_amount ?? inv.pre_tax_amount ?? 0) + Number(inv.env_tax_amount || 0)
      );
      const vatAmt = Math.round(Number(inv.vat_amount || 0));
      const total = Math.round(Number(inv.total_amount || subPlusEnv + vatAmt || 0));
      const isPaid =
        inv.payment_status === 'PAID_BANK' ||
        inv.payment_status === 'PAID_CASH_VP' ||
        inv.payment_status === 'PAID_CASH_STATION' ||
        inv.payment_status === 'PAID';
      const paidAmt = isPaid ? total : Math.round(Number(inv.paid_amount || 0));
      const postingMode = String(inv.posting_mode || '').toUpperCase();
      const targetAcc =
        inv.target_account ||
        inv.debit_account ||
        (inv.voucher_id ? voucherDebitMap.get(String(inv.voucher_id)) : '') ||
        (postingMode === 'SERVICE_EXPENSE'
          ? '6427'
          : postingMode === 'ASSET_OR_TOOL'
            ? '211'
            : inv.item_category === 'FREIGHT'
              ? '1562'
              : '1561');
      const isStockMode = postingMode
        ? postingMode === 'INVENTORY_STOCK'
        : String(targetAcc).startsWith('156') || String(targetAcc).startsWith('152') || String(targetAcc).startsWith('153');

      const lineItems = normalizeInvoiceLineItems(inv, {
        fallbackDesc: inv.item_description || inv.note || 'Hàng hóa / Dịch vụ mua vào',
        fallbackAmount: subPlusEnv || total,
      });
      const itemDesc = buildInvoiceItemSummary(lineItems, inv.item_description || inv.note || 'Hàng hóa / Dịch vụ mua vào');
      const totalQty = lineItems.reduce((s, l) => s + Number(l.raw_qty || 0), 0);

      map.set(`PI-${inv.id}`, {
        rowKey: `PI-${inv.id}`,
        purchase_invoice_id: inv.id,
        source: 'HĐ Đầu vào',
        invoice_date: (inv.invoice_date || '').slice(0, 10),
        invoice_no: invNo,
        invoice_symbol: inv.invoice_serial || inv.serial || inv.invoice_symbol || '',
        seller_name: inv.seller_name || 'Nhà cung cấp',
        seller_tax_code: inv.seller_tax_code || '',
        partner_id: inv.supplier_id || inv.partner_id || inv.seller_tax_code || inv.seller_name,
        item_desc: itemDesc,
        line_items: lineItems,
        quantity: totalQty,
        unit_price: lineItems[0]?.unit_price || 0,
        posting_mode: postingMode || (isStockMode ? 'INVENTORY_STOCK' : 'SERVICE_EXPENSE'),
        isStockMode,
        target_account: targetAcc,
        vat_group: inv.vat_group || 1,
        is_cit_deductible: inv.is_cit_deductible,
        pre_tax_amount: subPlusEnv || Math.max(0, total - vatAmt),
        vat_amount: vatAmt,
        total_amount: total,
        paid_amount: Math.min(total, paidAmt),
        remaining_debt: Math.max(0, total - paidAmt),
        paid_voucher_no: inv.paid_voucher_no || '',
        payment_status: isPaid ? inv.payment_status : paidAmt > 0 ? 'PARTIAL' : 'UNPAID',
        station_code: inv.station_code || 'VP',
        raw: inv,
      });
    });

    (xmlInputInvoices || []).forEach((xml) => {
      const invNo = xml.invoice_number || xml.invoice_no || String(xml.id);
      const exists = Array.from(map.values()).some((r) => r.invoice_no === invNo);
      if (exists) return;
      const preTax = Math.round(Number(xml.pre_tax_amount || 0));
      const total = Math.round(Number(xml.total_amount || preTax + Number(xml.vat_amount || 0)));
      const targetAcc = xml.target_account || '';
      const isStockMode = !targetAcc || String(targetAcc).startsWith('156');
      const lineItems = normalizeInvoiceLineItems(xml, {
        fallbackDesc: xml.item_name || xml.description || 'Vật tư / Xăng dầu nhập XML',
        fallbackAmount: preTax || total,
      });
      map.set(`XML-${xml.id}`, {
        rowKey: `XML-${xml.id}`,
        purchase_invoice_id: null,
        source: 'XML Đầu vào',
        invoice_date: (xml.invoice_date || '').slice(0, 10),
        invoice_no: invNo,
        invoice_symbol: xml.invoice_symbol || '',
        seller_name: xml.seller_name || 'Nhà cung cấp XML',
        seller_tax_code: xml.seller_tax_code || '',
        partner_id: xml.seller_tax_code || xml.seller_name,
        item_desc: buildInvoiceItemSummary(lineItems, xml.item_name || xml.description || 'Vật tư / Xăng dầu nhập XML'),
        line_items: lineItems,
        quantity: lineItems.reduce((s, l) => s + Number(l.raw_qty || 0), 0),
        unit_price: lineItems[0]?.unit_price || 0,
        posting_mode: isStockMode ? 'INVENTORY_STOCK' : 'SERVICE_EXPENSE',
        isStockMode,
        target_account: targetAcc,
        pre_tax_amount: preTax,
        vat_amount: Math.round(Number(xml.vat_amount || 0)),
        total_amount: total,
        paid_amount: 0,
        remaining_debt: total,
        paid_voucher_no: '',
        payment_status: 'UNPAID',
        station_code: xml.station_code || 'VP',
        raw: xml,
      });
    });

    return Array.from(map.values()).sort((a, b) => (b.invoice_date || '').localeCompare(a.invoice_date || ''));
  }, [purchaseInvoices, xmlInputInvoices, allJournalEntries]);

  const filteredPurchaseRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return purchaseRows.filter((r) => {
      if (xmlCategoryFilter === '1561' && !String(r.target_account).startsWith('1561')) return false;
      if (xmlCategoryFilter === '1562' && !String(r.target_account).startsWith('1562')) return false;
      if (xmlCategoryFilter === '64X' && !String(r.target_account).startsWith('64')) return false;
      if (!q) return true;
      return (
        (r.invoice_no || '').toLowerCase().includes(q) ||
        (r.seller_name || '').toLowerCase().includes(q) ||
        (r.seller_tax_code || '').toLowerCase().includes(q) ||
        (r.item_desc || '').toLowerCase().includes(q)
      );
    });
  }, [purchaseRows, xmlCategoryFilter, searchTerm]);

  // Sổ công nợ Nhà cung cấp S31-DN (TK 331 — hợp nhất cả Danh bạ partners & Số dư đầu kỳ 331)
  const supplierLedgerRows = useMemo(() => {
    const { fromDate, toDate } = getMonthDateRange(periodMonth);
    const pMap = computePartnerBalances(fromDate, toDate, openingBalances, allJournalEntries, suppliers);
    const mergedMap = new Map();
    const cleanTaxKey = (v) => String(v || '').trim().replace(/[\s.-]+/g, '').toUpperCase();

    suppliers.forEach((s) => {
      const k = cleanTaxKey(s.tax_code) || String(s.partner_code || s.id || '').toUpperCase();
      if (!k) return;
      mergedMap.set(k, s);
    });

    (Array.isArray(openingBalances?.partners) ? openingBalances.partners : []).forEach((row) => {
      if (!row) return;
      const pType = String(row.partner_type || row.role || '').toUpperCase();
      const acc = String(row.account_code || '').trim();
      if (!(pType === 'SUPPLIER' || acc.startsWith('331'))) return;
      const k = cleanTaxKey(row.tax_code) || String(row.partner_code || row.partner_id || row.id || '').toUpperCase();
      if (!k || mergedMap.has(k)) return;
      mergedMap.set(k, {
        id: row.partner_id || row.id || k,
        partner_code: row.partner_code || row.tax_code || k,
        partner_name: row.partner_name || row.name || k,
        tax_code: row.tax_code || '',
        opening_credit_331: Number(row.opening_credit || 0) - Number(row.opening_debit || 0),
      });
    });

    const ledgerList = Object.values(pMap || {});
    return Array.from(mergedMap.values()).map((s) => {
      const sTax = cleanTaxKey(s.tax_code);
      const sCode = String(s.partner_code || '').trim().toUpperCase();
      const resolvedName = s.partner_name || s.full_name || s.company_name || s.short_name || '';
      const b = ledgerList.find((x) => {
        const xTax = cleanTaxKey(x.tax_code);
        if (sTax.length >= 9 && xTax.length >= 9 && xTax === sTax) return true;
        if (sCode && String(x.partner_code || '').trim().toUpperCase() === sCode) return true;
        if (resolvedName && String(x.name || '').trim().toLowerCase() === resolvedName.toLowerCase()) return true;
        return false;
      });
      const openCredit = Number(b?.ap_open_credit ?? s.opening_credit_331 ?? 0) - Number(b?.ap_open_debit ?? 0);
      const periodCr = Number(b?.ap_period_credit ?? 0);
      const periodDr = Number(b?.ap_period_debit ?? 0);
      const closeCredit = openCredit + periodCr - periodDr;
      return {
        ...s,
        displayName: resolvedName || s.partner_code || 'Nhà cung cấp',
        openCredit,
        periodCr,
        periodDr,
        closeCredit,
      };
    });
  }, [periodMonth, openingBalances, allJournalEntries, suppliers]);

  // Chứng từ giảm giá / trả lại hàng mua (Nợ 331 / Có 1561/1562)
  const purchaseReturnEntries = useMemo(
    () =>
      (allJournalEntries || []).filter(
        (e) =>
          (e.debit_account || '').startsWith('331') &&
          ((e.credit_account || '').startsWith('156') || (e.source_module || '').includes('Trả lại hàng mua'))
      ),
    [allJournalEntries]
  );

  // Mở Modal trả tiền 1 chạm từ hóa đơn mua hàng
  const openPaySupplierModal = (row) => {
    const defaultAmt = row ? Math.max(0, Number(row.remaining_debt || row.total_amount || 0)) : 0;
    const defaultBank = companyBanks[0]?.sub_account || '1121.ACB';
    setPayError('');
    setPayModal({
      purchase_invoice_id: row?.purchase_invoice_id || null,
      invoice_no: row?.invoice_no || '',
      voucher_type: 'BN',
      voucher_date: getTodayVN(),
      partner_id: row?.partner_id || suppliers[0]?.tax_code || suppliers[0]?.partner_code || '',
      partner_name: row?.seller_name || suppliers[0]?.partner_name || suppliers[0]?.full_name || '',
      partner_tax_code: row?.seller_tax_code || suppliers[0]?.tax_code || '',
      credit_account: defaultBank,
      debit_account: '331',
      amount: defaultAmt,
      reason: row?.invoice_no
        ? `Thanh toán tiền hàng hóa đơn số ${row.invoice_no} (${row.seller_name})`
        : 'Thanh toán công nợ Nhà cung cấp',
      station_id: row?.station_code || 'VP',
    });
  };

  const handleConfirmPaySupplier = async (e) => {
    e.preventDefault();
    setPayError('');
    if (!payModal) return;
    if (!payModal.partner_name) {
      setPayError('Vui lòng chọn Nhà cung cấp nhận thanh toán (TK 331).');
      return;
    }
    const amt = Math.round(Number(payModal.amount || 0));
    if (amt <= 0) {
      setPayError('Số tiền thanh toán phải lớn hơn 0.');
      return;
    }
    if (payModal.voucher_date <= accountingLockDate) {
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
          station_id: payModal.station_id || 'VP',
          purchase_invoice_id: payModal.purchase_invoice_id || undefined,
          attached_docs_note: payModal.invoice_no ? `Theo HĐ đầu vào số ${payModal.invoice_no}` : 'Thanh toán công nợ NCC',
        },
        userProfile
      );
      if (!res?.success) {
        setPayError(res?.error || 'Không thể lập chứng từ thanh toán NCC.');
        return;
      }
      setPayModal(null);
      showToast(`Đã lập ${res.voucher_no} thanh toán ${formatVND(amt)} ₫ cho ${payModal.partner_name}.`);
      if (res.voucher) setPreviewDoc({ voucherData: res.voucher });
    } finally {
      setIsPaying(false);
    }
  };

  const openReturnDiscountModal = () => {
    const firstSup = suppliers[0];
    setReturnError('');
    setReturnModal({
      entry_date: getTodayVN(),
      partner_id: firstSup?.tax_code || firstSup?.partner_code || '',
      partner_name: firstSup?.full_name || firstSup?.company_name || '',
      station_code: 'VP',
      credit_account: '1561',
      goods_amount: 0,
      vat_amount: 0,
      reason: 'Giảm giá hàng mua / Xuất trả lại hàng cho Nhà cung cấp',
    });
  };

  const handleSaveReturnDiscount = async (e) => {
    e.preventDefault();
    setReturnError('');
    if (!returnModal) return;
    if (!returnModal.partner_id) {
      setReturnError('Bắt buộc chọn Nhà cung cấp (TK 331).');
      return;
    }
    if (returnModal.entry_date <= accountingLockDate) {
      setReturnError(`Kỳ kế toán đến ngày ${accountingLockDate} đã khóa sổ.`);
      return;
    }
    const goodsAmt = Math.round(Number(returnModal.goods_amount || 0));
    const vatAmt = Math.round(Number(returnModal.vat_amount || 0));
    if (!returnModal.credit_account) {
      setReturnError('Vui lòng chọn Tài khoản Có (không tự mặc định 1561).');
      return;
    }
    if (goodsAmt <= 0) {
      setReturnError('Giá trị hàng giảm giá / trả lại phải lớn hơn 0.');
      return;
    }

    const lines = [
      {
        description: returnModal.reason,
        debit_account: '331',
        credit_account: returnModal.credit_account,
        partner_id: returnModal.partner_id,
        partner_name: returnModal.partner_name,
        station_code: returnModal.station_code || 'VP',
        amount: goodsAmt,
      },
    ];
    if (vatAmt > 0) {
      lines.push({
        description: `Giảm thuế GTGT đầu vào tương ứng (${returnModal.reason})`,
        debit_account: '331',
        credit_account: '1331',
        partner_id: returnModal.partner_id,
        partner_name: returnModal.partner_name,
        station_code: returnModal.station_code || 'VP',
        amount: vatAmt,
      });
    }

    setIsSavingReturn(true);
    try {
      const res = await addManualVoucherBatch(
        {
          voucher_type: 'NVK',
          entry_date: returnModal.entry_date,
          source_module: 'Giảm giá / Trả lại hàng mua',
          reason: returnModal.reason,
          partner_id: returnModal.partner_id,
          partner_name: returnModal.partner_name,
          station_code: returnModal.station_code || 'VP',
          lines,
        },
        userProfile
      );
      if (!res?.success) {
        setReturnError(res?.error || 'Không thể ghi sổ chứng từ trả lại / giảm giá hàng mua.');
        return;
      }
      setReturnModal(null);
      showToast(`Đã ghi nhận ${res.voucher_no} (${formatVND(goodsAmt + vatAmt)} ₫).`);
      if (res.voucher) setPreviewDoc({ voucherData: res.voucher });
    } finally {
      setIsSavingReturn(false);
    }
  };

  const openPrintPNK = (row) => {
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
              unit: row.quantity > 0 ? 'Lít' : 'Lô',
              doc_qty: row.quantity || 1,
              actual_qty: row.quantity || 1,
              unit_price: row.unit_price || row.pre_tax_amount || row.total_amount,
              amount: row.pre_tax_amount || row.total_amount,
            },
          ];

    setPreviewDoc({
      voucherData: {
        voucher_no: `PNK-${String(row.invoice_no || '001').slice(-6)}`,
        voucher_type: 'PNK',
        voucher_date: row.invoice_date || getTodayVN(),
        station_id: row.station_code || 'VP',
        partner_name: row.seller_name,
        partner_tax_code: row.seller_tax_code,
        reason: row.item_desc,
        debit_account: row.target_account || '1561',
        credit_account: '331',
        amount: row.pre_tax_amount || row.total_amount,
        source_ref_id: `HĐ ${row.invoice_symbol ? `${row.invoice_symbol}/` : ''}${row.invoice_no}`,
        items: printItems,
      },
    });
  };

  const openPrintBBDCCN = (sup) => {
    if (!sup) return;
    setPreviewDoc({
      voucherData: {
        voucher_no: `BBDCCN-331-${periodMonth.replace('-', '')}`,
        voucher_type: 'BBDCCN',
        voucher_date: getTodayVN(),
        account_code: '331',
        period_label: `Tháng ${periodMonth.split('-')[1]}/${periodMonth.split('-')[0]}`,
        partner_name: sup.displayName,
        partner_tax_code: sup.tax_code,
        opening_balance: sup.openCredit,
        period_increase: sup.periodCr,
        period_decrease: sup.periodDr,
        amount: Math.max(0, sup.closeCredit),
        reason: `Hai bên thống nhất đối chiếu công nợ phải trả NCC (TK 331) kỳ ${periodMonth} theo các hóa đơn xăng dầu / dịch vụ đã giao nhận.`,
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
          Phân hệ <span className="font-semibold text-[var(--ink)]">Mua hàng (1561 / 1562 / 331)</span> chứa giá vốn nhập đầu mối và công nợ Nhà cung cấp, chỉ dành cho Giám đốc và Kế toán.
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
    { id: 'orders', label: 'Đặt hàng xăng dầu', icon: 'ph ph-truck', badge: inventoryBatches.length },
    { id: 'xml_invoices', label: 'HĐ đầu vào XML (1561/1562)', icon: 'ph ph-file-code', badge: purchaseRows.filter((r) => r.remaining_debt > 0).length },
    { id: 'returns_discounts', label: 'Giảm giá & Trả hàng', icon: 'ph ph-arrow-u-up-left', badge: purchaseReturnEntries.length },
    { id: 'supplier_debt', label: 'Công nợ NCC (S31-DN)', icon: 'ph ph-users-three' },
  ];

  const flowNodes = [
    {
      id: 'orders',
      label: 'Đặt hàng & Chiết khấu ngày',
      sublabel: 'Chiết khấu Petrolimex, ĐXMH & Đơn đặt hàng',
      icon: 'ph ph-truck',
      accentClass: 'bg-[var(--ok-soft)] text-[var(--ok)]',
      menuItems: [
        { id: 'po_view', label: 'Đặt hàng & Bảng chiết khấu ngày', desc: 'Lập ĐXMH, Đơn đặt hàng & Đề nghị thanh toán', icon: 'ph ph-truck', onClick: () => setHubTab('orders') },
        { id: 'market_go', label: 'Mở Bảng tin thị trường & GCS', desc: 'Theo dõi giá thế giới & dự báo kỳ 15h Thứ Năm', icon: 'ph ph-chart-line-up', onClick: () => setActiveTab?.('world_market') },
        { id: 'tank_go', label: 'Ghi nhận Nhập xe bồn tại trạm', desc: 'Kiểm định bồn trước & sau nhập', icon: 'ph ph-drop-half-bottom', onClick: () => setActiveTab?.('tanks') },
      ],
    },
    {
      id: 'xml_in',
      label: 'Xử lý HĐ đầu vào XML',
      sublabel: 'PNK (1561) • Cước 1562 • Dịch vụ 64x',
      icon: 'ph ph-file-code',
      accentClass: 'bg-[var(--teal-soft)] text-[var(--teal)]',
      menuItems: [
        { id: 'x1561', label: 'Hóa đơn Nhập kho Xăng dầu (1561)', badge: 'PNK', icon: 'ph ph-package', onClick: () => { setXmlCategoryFilter('1561'); setHubTab('xml_invoices'); } },
        { id: 'x1562', label: 'Hóa đơn Cước vận chuyển (1562)', badge: '1562', icon: 'ph ph-truck', onClick: () => { setXmlCategoryFilter('1562'); setHubTab('xml_invoices'); } },
        { id: 'x64x', label: 'Hóa đơn Chi phí Mua dịch vụ (641/642)', badge: 'MDV', icon: 'ph ph-receipt', onClick: () => { setXmlCategoryFilter('64X'); setHubTab('xml_invoices'); } },
        { id: 'x_import', label: 'Import / Đồng bộ XML chuẩn', badge: 'XML', icon: 'ph ph-upload-simple', onClick: () => setActiveTab?.('ledgers_tax') },
      ],
    },
    {
      id: 'returns',
      label: 'Giảm giá / Trả lại hàng mua',
      sublabel: 'Điều chỉnh Nợ 331 / Có 1561, 1331',
      icon: 'ph ph-arrow-u-up-left',
      accentClass: 'bg-[var(--fuel-soft)] text-[var(--fuel)]',
      onClick: openReturnDiscountModal,
    },
    {
      id: 'pay_331',
      label: 'Trả tiền theo hóa đơn (331)',
      sublabel: 'Lập UNC / Phiếu Chi Nợ 331 / Có 1121|1111',
      icon: 'ph ph-bank',
      accentClass: 'bg-[var(--teal-soft)] text-[var(--teal)]',
      onClick: () => setHubTab('xml_invoices'),
    },
  ];

  const quickReports = [
    { id: 'r_purchase_detail', label: 'Sổ chi tiết mua hàng & HĐ XML', code: '1561/1562', icon: 'ph ph-list-checks', onClick: () => { setXmlCategoryFilter('ALL'); setHubTab('xml_invoices'); } },
    { id: 'r_s31dn', label: 'Sổ chi tiết Công nợ Nhà cung cấp', code: 'S31-DN', icon: 'ph ph-users-three', onClick: () => setHubTab('supplier_debt') },
    { id: 'r_bbdcnn', label: 'In Biên bản Đối chiếu Công nợ 331', code: 'BBĐCCN', icon: 'ph ph-printer', onClick: () => { const topSup = supplierLedgerRows[0]; if (topSup) openPrintBBDCCN(topSup); else setHubTab('supplier_debt'); } },
    { id: 'r_vat_in', label: 'Bảng kê Hóa đơn & Thuế GTGT đầu vào', code: '1331', icon: 'ph ph-file-xls', onClick: () => setActiveTab?.('ledgers_tax') },
  ];

  const bottomShortcuts = [
    { id: 's_partners', label: 'Nhà cung cấp (331)', icon: 'ph ph-buildings', onClick: () => setHubTab('supplier_debt') },
    { id: 's_items', label: 'Danh mục VTHH', icon: 'ph ph-package', onClick: () => setActiveTab?.('items_catalog') },
    { id: 's_market', label: 'Bảng tin thị trường', icon: 'ph ph-chart-line-up', onClick: () => setActiveTab?.('world_market') },
    { id: 's_bank', label: 'Tiền gửi & UNC', icon: 'ph ph-coins', onClick: () => setActiveTab?.('treasury_loans') },
    { id: 's_templates', label: 'Chứng từ & In ấn', icon: 'ph ph-printer', onClick: () => setActiveTab?.('voucher_templates') },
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
        title="Mua hàng & Công nợ đầu mối"
        headerBadge={
          <Badge tone="neutral" variant="outline">
            {accountingLockDate ? `Khóa sổ đến: ${accountingLockDate}` : 'Chưa khóa sổ'}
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
              onClick={() => openPaySupplierModal(null)}
            >
              <i className="ph ph-plus" />
              <span>Trả tiền NCC (UNC)</span>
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
        {hubTab === 'orders' && (
          <FuelProcurementTab onOpenRequestsTab={() => setActiveTab?.('requests')} />
        )}

        {hubTab === 'xml_invoices' && (
          <DataTableShell>
            <div className="px-4 py-3 border-b border-[var(--line)] bg-[var(--surface-muted)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { id: 'ALL', label: 'Tất cả' },
                  { id: '1561', label: 'Hàng hóa (1561)' },
                  { id: '1562', label: 'Cước thu mua (1562)' },
                  { id: '64X', label: 'Dịch vụ (641/642)' },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setXmlCategoryFilter(f.id)}
                    className={`px-3 h-8 rounded-[var(--radius-sm)] text-xs font-medium cursor-pointer transition-colors ${
                      xmlCategoryFilter === f.id
                        ? 'bg-[var(--teal)] text-white'
                        : 'bg-[var(--surface)] border border-[var(--line)] text-[var(--ink-2)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                {selectedInvKeys.length > 0 && (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    icon="ph-receipt"
                    disabled={isCreatingInvDntt}
                    onClick={handleCreateDnttFromInvoices}
                  >
                    {isCreatingInvDntt ? 'Đang tạo ĐNTT...' : `Tạo Đề nghị thanh toán (${selectedInvKeys.length} HĐ)`}
                  </Button>
                )}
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
                    placeholder="Tìm số HĐ, NCC, MST..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="erp-input erp-input-search w-full !pl-9"
                  />
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="erp-table w-full text-left border-collapse">
                <thead>
                  <tr>
                    <th className="py-2 px-3 w-9 text-center">
                      <input
                        type="checkbox"
                        className="w-3.5 h-3.5 rounded accent-teal-700 cursor-pointer"
                        checked={
                          filteredPurchaseRows.length > 0 &&
                          filteredPurchaseRows.every((r) => selectedInvKeys.includes(r.rowKey))
                        }
                        onChange={(e) =>
                          setSelectedInvKeys(e.target.checked ? filteredPurchaseRows.map((r) => r.rowKey) : [])
                        }
                      />
                    </th>
                    <th className="py-2 px-3">Ngày HĐ</th>
                    <th className="py-2 px-3">Số HĐ</th>
                    <th className="py-2 px-3">Nhà cung cấp</th>
                    <th className="py-2 px-3">TK Nợ / Nhóm thuế</th>
                    <th className="py-2 px-3 text-right">Tổng TT</th>
                    <th className="py-2 px-3 text-right">Còn nợ (331)</th>
                    <th className="py-2 px-3 text-right">Thao tác 1 chạm</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPurchaseRows.map((r) => (
                    <tr key={r.rowKey}>
                      <td className="py-2.5 px-3 text-center">
                        <input
                          type="checkbox"
                          className="w-3.5 h-3.5 rounded accent-teal-700 cursor-pointer"
                          checked={selectedInvKeys.includes(r.rowKey)}
                          onChange={(e) =>
                            setSelectedInvKeys((prev) =>
                              e.target.checked ? [...prev, r.rowKey] : prev.filter((k) => k !== r.rowKey)
                            )
                          }
                        />
                      </td>
                      <td className="py-2.5 px-3 erp-mono whitespace-nowrap text-[var(--ink-2)] tabular-nums">{formatDateVN(r.invoice_date)}</td>
                      <td className="py-2.5 px-3 erp-mono font-semibold text-[var(--ink)]">{r.invoice_no}</td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-[var(--ink)] line-clamp-1">{r.seller_name}</div>
                        <div className="text-[11px] text-[var(--mute)] line-clamp-1">{r.item_desc}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="erp-mono font-semibold text-[var(--teal)]">{r.target_account || '—'}</div>
                        <div className="flex items-center gap-1 mt-0.5">
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${Number(r.vat_group || 1) === 5 || Number(r.vat_group || 1) === 2 ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-700'}`}>
                            Nhóm {r.vat_group || 1}
                          </span>
                          {(r.is_cit_deductible === false || r.tax_non_deductible_b4) && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-700">B4</span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right erp-mono tabular-nums text-[var(--ink)]">{formatVND(r.total_amount)} ₫</td>
                      <td className="py-2.5 px-3 text-right erp-mono font-semibold tabular-nums">
                        {r.remaining_debt > 0 ? (
                          <span className="text-[var(--fuel)]">{formatVND(r.remaining_debt)} ₫</span>
                        ) : (
                          <Badge tone="ok" variant="soft">Đã trả</Badge>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1.5">
                        {r.remaining_debt > 0 && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => openPaySupplierModal(r)}
                            className="!border-[var(--teal)] !text-[var(--teal)]"
                          >
                            Trả tiền hóa đơn này
                          </Button>
                        )}
                        {r.isStockMode ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => openPrintPNK(r)}
                          >
                            In PNK
                          </Button>
                        ) : (
                          <span className="inline-block px-2 py-1 rounded text-[11px] font-medium bg-slate-100 text-slate-500">
                            Chi phí / DV
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {filteredPurchaseRows.length === 0 && (
                    <tr>
                      <td colSpan={7}>
                        <EmptyState
                          icon="ph-file-code"
                          title="Không có chứng từ mua hàng phù hợp"
                          description="Thay đổi bộ lọc nhóm tài khoản hoặc từ khóa tìm kiếm để xem các hóa đơn đầu vào."
                        />
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </DataTableShell>
        )}

        {hubTab === 'returns_discounts' && (
          <DataTableShell
            title="Chứng từ Giảm giá / Trả lại hàng mua (Nợ 331 / Có 156x, 1331)"
            right={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={openReturnDiscountModal}
                className="!border-[var(--fuel)]/40 !text-[var(--fuel)]"
              >
                <i className="ph ph-plus"></i>
                <span>Lập chứng từ Giảm giá / Trả hàng</span>
              </Button>
            }
          >
            <div className="px-4 py-2 border-b border-[var(--line)] bg-[var(--surface-muted)] text-[11px] text-[var(--ink-2)]">
              Giảm trừ trực tiếp công nợ Nhà cung cấp và tồn kho / chi phí mua hàng
            </div>
            <div className="overflow-x-auto">
              <table className="erp-table w-full text-left border-collapse">
                <thead>
                  <tr>
                    <th className="py-2 px-3">Ngày CT</th>
                    <th className="py-2 px-3">Số CT</th>
                    <th className="py-2 px-3">Nhà cung cấp</th>
                    <th className="py-2 px-3">Diễn giải</th>
                    <th className="py-2 px-3">Nợ / Có</th>
                    <th className="py-2 px-3 text-right">Số tiền</th>
                    <th className="py-2 px-3 text-right">In A4</th>
                  </tr>
                </thead>
                <tbody>
                  {purchaseReturnEntries.map((e) => (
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
                  {purchaseReturnEntries.length === 0 && (
                    <tr>
                      <td colSpan={7}>
                        <EmptyState
                          icon="ph-arrow-u-up-left"
                          title="Chưa phát sinh chứng từ Giảm giá / Trả lại hàng mua"
                          description="Nhấn Lập chứng từ Giảm giá / Trả hàng để ghi nhận điều chỉnh công nợ NCC."
                        />
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </DataTableShell>
        )}

        {hubTab === 'supplier_debt' && (
          <DataTableShell
            title="Sổ chi tiết công nợ Nhà cung cấp (Mẫu S31-DN — TK 331)"
            right={<Badge tone="neutral" variant="outline">Kỳ: {periodMonth}</Badge>}
          >
            <div className="px-4 py-2 border-b border-[var(--line)] bg-[var(--surface-muted)] text-[11px] text-[var(--ink-2)]">
              Đối chiếu số dư đầu kỳ, mua hàng trong kỳ, đã trả và còn nợ
            </div>
            <div className="overflow-x-auto">
              <table className="erp-table w-full text-left border-collapse">
                <thead>
                  <tr>
                    <th className="py-2 px-3">Mã NCC</th>
                    <th className="py-2 px-3">Tên Nhà cung cấp</th>
                    <th className="py-2 px-3 text-right">Dư Có đầu kỳ</th>
                    <th className="py-2 px-3 text-right">PS Tăng (Có 331)</th>
                    <th className="py-2 px-3 text-right">Đã trả (Nợ 331)</th>
                    <th className="py-2 px-3 text-right">Còn nợ cuối kỳ</th>
                    <th className="py-2 px-3 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {supplierLedgerRows.map((sup) => (
                    <tr key={sup.id || sup.partner_code}>
                      <td className="py-2.5 px-3 erp-mono font-semibold text-[var(--ink-2)]">{sup.partner_code || sup.tax_code}</td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-[var(--ink)]">{sup.displayName}</div>
                        <div className="text-[11px] erp-mono text-[var(--mute)]">MST: {sup.tax_code || '—'}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right erp-mono tabular-nums text-[var(--ink-2)]">{formatVND(sup.openCredit)} ₫</td>
                      <td className="py-2.5 px-3 text-right erp-mono tabular-nums text-[var(--teal)]">{formatVND(sup.periodCr)} ₫</td>
                      <td className="py-2.5 px-3 text-right erp-mono tabular-nums text-[var(--ok)]">{formatVND(sup.periodDr)} ₫</td>
                      <td className="py-2.5 px-3 text-right erp-mono font-semibold tabular-nums text-[var(--fuel)]">{formatVND(sup.closeCredit)} ₫</td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1.5">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            openPaySupplierModal({
                              seller_name: sup.displayName,
                              seller_tax_code: sup.tax_code,
                              partner_id: sup.tax_code || sup.partner_code || sup.displayName,
                              remaining_debt: Math.max(0, sup.closeCredit),
                              station_code: 'VP',
                            })
                          }
                          className="!border-[var(--teal)] !text-[var(--teal)]"
                        >
                          Trả tiền
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => openPrintBBDCCN(sup)}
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

      {/* MODAL TRẢ TIỀN HÓA ĐƠN / NCC (NỢ 331 / CÓ 1121|1111) */}
      {payModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#12232B]/40 p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] max-w-lg w-full border border-[var(--line)] overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--surface)]">
              <div>
                <h3 className="text-[15px] font-semibold text-[var(--ink)]">Trả tiền Nhà cung cấp theo Hóa đơn (Nợ 331)</h3>
                <p className="text-[11px] text-[var(--ink-2)] mt-0.5">Sinh chứng từ UNC / Phiếu Chi chuẩn TT99 và cập nhật công nợ 331</p>
              </div>
              <button
                type="button"
                onClick={() => setPayModal(null)}
                className="w-8 h-8 rounded-[var(--radius-sm)] text-[var(--ink-2)] hover:bg-[var(--surface-muted)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-base" />
              </button>
            </div>
            <form onSubmit={handleConfirmPaySupplier} className="p-5 space-y-4 text-xs">
              {payError && (
                <div className="p-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-[var(--flame)] font-medium">{payError}</div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Ngày chứng từ *</label>
                  <input
                    type="date"
                    required
                    value={payModal.voucher_date}
                    onChange={(e) => setPayModal({ ...payModal, voucher_date: e.target.value })}
                    className="erp-input w-full"
                  />
                </div>
                <div>
                  <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Hình thức (TK Có) *</label>
                  <select
                    value={payModal.credit_account}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPayModal({
                        ...payModal,
                        credit_account: val,
                        voucher_type: val.startsWith('1111') ? 'PC' : 'BN',
                      });
                    }}
                    className="erp-input w-full erp-mono font-medium"
                  >
                    {companyBanks.map((b) => (
                      <option key={b.sub_account} value={b.sub_account}>
                        {b.sub_account} — {b.bank_name} (UNC)
                      </option>
                    ))}
                    <option value="1111-VP">1111-VP — Quỹ Tiền mặt VP (Phiếu chi)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Nhà cung cấp thụ hưởng (TK Nợ 331) *</label>
                <select
                  value={payModal.partner_name}
                  onChange={(e) => {
                    const matched = suppliers.find((s) => (s.full_name || s.company_name) === e.target.value);
                    setPayModal({
                      ...payModal,
                      partner_name: e.target.value,
                      partner_id: matched?.tax_code || matched?.partner_code || e.target.value,
                      partner_tax_code: matched?.tax_code || '',
                    });
                  }}
                  className="erp-input w-full"
                >
                  {payModal.partner_name && !suppliers.some((s) => (s.full_name || s.company_name) === payModal.partner_name) && (
                    <option value={payModal.partner_name}>{payModal.partner_name}</option>
                  )}
                  {suppliers.map((s) => {
                    const nm = s.full_name || s.company_name || s.short_name;
                    return (
                      <option key={s.id || nm} value={nm}>
                        {nm}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div>
                <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Số tiền thanh toán (VNĐ) *</label>
                <CurrencyInput
                  required
                  value={payModal.amount}
                  onChange={(val) => setPayModal({ ...payModal, amount: val })}
                />
              </div>

              {String(payModal.credit_account).startsWith('1111') && Number(payModal.amount || 0) >= nonCashThreshold && (
                <div className="p-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-[var(--flame)] font-medium leading-relaxed">
                  Cảnh báo Luật Thuế: Khoản chi &gt;= {formatVND(nonCashThreshold)} ₫ thanh toán bằng tiền mặt (1111) sẽ không đủ điều kiện khấu trừ thuế GTGT. Khuyến nghị chuyển sang Ủy nhiệm chi (1121).
                </div>
              )}

              <div>
                <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Nội dung thanh toán</label>
                <input
                  type="text"
                  required
                  value={payModal.reason}
                  onChange={(e) => setPayModal({ ...payModal, reason: e.target.value })}
                  className="erp-input w-full"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[var(--line)]">
                <Button type="button" variant="secondary" size="lg" onClick={() => setPayModal(null)}>
                  Hủy
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  disabled={isPaying}
                >
                  {isPaying ? 'Đang ghi sổ...' : `Lưu & In ${payModal.credit_account.startsWith('1111') ? 'Phiếu chi' : 'UNC'}`}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL GIẢM GIÁ / TRẢ LẠI HÀNG MUA */}
      {returnModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#12232B]/40 p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] max-w-lg w-full border border-[var(--line)] overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--surface)]">
              <div>
                <h3 className="text-[15px] font-semibold text-[var(--ink)]">Lập chứng từ Giảm giá / Trả lại hàng mua</h3>
                <p className="text-[11px] text-[var(--ink-2)] mt-0.5">Hạch toán Nợ 331 / Có 1561 (hoặc 1562) & Có 1331</p>
              </div>
              <button
                type="button"
                onClick={() => setReturnModal(null)}
                className="w-8 h-8 rounded-[var(--radius-sm)] text-[var(--ink-2)] hover:bg-[var(--surface-muted)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-base" />
              </button>
            </div>
            <form onSubmit={handleSaveReturnDiscount} className="p-5 space-y-4 text-xs">
              {returnError && (
                <div className="p-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-[var(--flame)] font-medium">{returnError}</div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Ngày chứng từ *</label>
                  <input
                    type="date"
                    required
                    value={returnModal.entry_date}
                    onChange={(e) => setReturnModal({ ...returnModal, entry_date: e.target.value })}
                    className="erp-input w-full"
                  />
                </div>
                <div>
                  <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">TK Có giảm kho/chi phí *</label>
                  <select
                    value={returnModal.credit_account}
                    onChange={(e) => setReturnModal({ ...returnModal, credit_account: e.target.value })}
                    className="erp-input w-full erp-mono font-medium"
                  >
                    <option value="1561">1561 — Hàng hóa kho bồn</option>
                    <option value="1562">1562 — Chi phí thu mua</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Nhà cung cấp (TK Nợ 331) *</label>
                <select
                  value={returnModal.partner_name}
                  onChange={(e) => {
                    const matched = suppliers.find((s) => (s.full_name || s.company_name) === e.target.value);
                    setReturnModal({
                      ...returnModal,
                      partner_name: e.target.value,
                      partner_id: matched?.tax_code || matched?.partner_code || e.target.value,
                    });
                  }}
                  className="erp-input w-full"
                >
                  {suppliers.map((s) => {
                    const nm = s.full_name || s.company_name || s.short_name;
                    return (
                      <option key={s.id || nm} value={nm}>
                        {nm}
                      </option>
                    );
                  })}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Giá trị chưa thuế (VNĐ) *</label>
                  <CurrencyInput
                    required
                    value={returnModal.goods_amount}
                    onChange={(val) => setReturnModal({ ...returnModal, goods_amount: val })}
                  />
                </div>
                <div>
                  <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Thuế GTGT giảm trừ (1331)</label>
                  <CurrencyInput
                    value={returnModal.vat_amount}
                    onChange={(val) => setReturnModal({ ...returnModal, vat_amount: val })}
                  />
                </div>
              </div>
              <div>
                <label className="erp-label block font-medium text-[var(--ink-2)] mb-1">Lý do giảm giá / trả hàng *</label>
                <input
                  type="text"
                  required
                  value={returnModal.reason}
                  onChange={(e) => setReturnModal({ ...returnModal, reason: e.target.value })}
                  className="erp-input w-full"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-[var(--line)]">
                <Button type="button" variant="secondary" size="lg" onClick={() => setReturnModal(null)}>
                  Hủy
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  disabled={isSavingReturn}
                >
                  {isSavingReturn ? 'Đang ghi sổ...' : 'Lưu chứng từ NVK'}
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
      {dnttPrintRecord && (
        <ProcurementPrintModal
          docType="PAYMENT_REQUEST"
          record={dnttPrintRecord}
          companyLegal={systemConfig?.companyLegal}
          onClose={() => setDnttPrintRecord(null)}
        />
      )}
    </div>
  );
}
