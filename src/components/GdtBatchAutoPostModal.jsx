import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import {
  fetchGdtInvoices,
  classifyGdtInvoicesWithAi,
  postPurchaseFromGdt,
  postPurchaseBatchFromGdt,
  postSalesFromGdt,
  postSalesBatchFromGdt,
} from '../services/gdtInvoiceService';
import { fetchStationInvoiceSerials } from '../services/stationAllocationService';
import {
  buildInvoiceItemsSummary,
  buildSupplierAccountHistory,
  classifyInboundInvoiceLocal,
  classifyOutboundInvoiceLocal,
  mergeAiClassifications,
  suggestTankAllocationsForInvoice,
} from '../utils/gdtAutoClassifyEngine';
import { getCompanyPaymentAccounts } from '../utils/tt99CustomAccounts';

const fmtVnd = (n) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')} ₫`;

const CONF_BADGE = {
  HIGH: { label: 'Chắc chắn', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  MEDIUM: { label: 'Gợi ý', cls: 'bg-sky-100 text-sky-800 border-sky-200' },
  REVIEW: { label: 'Cần xem lại', cls: 'bg-amber-100 text-amber-900 border-amber-300' },
  BLOCKED: { label: 'Bị chặn TCT', cls: 'bg-rose-100 text-rose-800 border-rose-200' },
};

const INBOUND_DEBIT_OPTIONS = [
  { code: '1561', label: '1561 — Hàng hóa xăng dầu / nhớt' },
  { code: '1562', label: '1562 — Chi phí thu mua (Cước VC xăng dầu)' },
  { code: '152', label: '152 — Nguyên vật liệu' },
  { code: '153', label: '153 — Công cụ, dụng cụ nhập kho' },
  { code: '242', label: '242 — Chi phí trả trước / CCDC phân bổ' },
  { code: '211', label: '211 — Tài sản cố định hữu hình (≥ 30tr)' },
  { code: '213', label: '213 — TSCĐ vô hình / Phần mềm (≥ 30tr)' },
  { code: '641', label: '641 — Chi phí bán hàng tại trạm (chung)' },
  { code: '6413', label: '6413 — Dụng cụ, đồ dùng tại trạm' },
  { code: '6417', label: '6417 — Dịch vụ mua ngoài tại trạm (Thuê trạm, điện nước)' },
  { code: '6418', label: '6418 — Chi phí bằng tiền khác tại trạm' },
  { code: '6421', label: '6421 — Chi phí nhân viên quản lý' },
  { code: '6423', label: '6423 — Đồ dùng văn phòng' },
  { code: '6427', label: '6427 — Dịch vụ mua ngoài (QLDN / Phần mềm)' },
  { code: '6428', label: '6428 — Phí NH / Tiếp khách / CP QLDN khác' },
  { code: '635', label: '635 — Chi phí lãi vay / tài chính' },
  { code: '811', label: '811 — Chi phí khác' },
];
const INBOUND_DEBIT_CODE_SET = new Set(INBOUND_DEBIT_OPTIONS.map((o) => o.code));

/**
 * GdtBatchAutoPostModal — Màn hình AI Định khoản & Hạch toán hàng loạt chuẩn TT99 (hỗ trợ cả Mua vào & Bán ra quá khứ chưa có M16).
 */
export default function GdtBatchAutoPostModal({
  isOpen,
  direction = 'INBOUND',
  periodFrom,
  periodTo,
  preselectedIds = [],
  preselectedInvoices = [],
  onClose,
  onCompleted,
}) {
  const { userProfile } = useAuth();
  const {
    stations = [],
    partners = [],
    creditCustomers = [],
    tankBaremTables = [],
    shiftLogs = [],
    purchaseInvoices = [],
    allJournalEntries = [],
    systemConfig,
    openingBalances,
    quickCreatePartner,
    refreshAccountingPeriod,
    refreshStationInfrastructure,
  } = useData();

  const paymentAccounts = useMemo(
    () => getCompanyPaymentAccounts(systemConfig, stations, openingBalances),
    [systemConfig, stations, openingBalances]
  );

  const isInbound = direction !== 'OUTBOUND';
  const [defaultStationId, setDefaultStationId] = useState(() => stations?.[0]?.id || '');
  const [onlyPreselected, setOnlyPreselected] = useState(false);
  const [plans, setPlans] = useState([]);
  const [loading, setLoading] = useState(false);
  const [aiStatus, setAiStatus] = useState('');
  const [posting, setPosting] = useState(false);
  const [postProgress, setPostProgress] = useState({ done: 0, total: 0, ok: 0, failed: 0 });
  const [banner, setBanner] = useState({ type: '', text: '' });

  // Đồng bộ trạm mặc định nếu stations mới tải về sau mount
  useEffect(() => {
    if (!defaultStationId && Array.isArray(stations) && stations.length > 0) {
      setDefaultStationId(stations[0].id);
    }
  }, [defaultStationId, stations]);

  // Chỉ cảnh báo trùng doanh thu bán lẻ nếu trong kỳ có ca M16 THỰC SỰ đã ghi sổ doanh thu (voucher_id != null)
  const hasM16InPeriod = useMemo(() => {
    if (isInbound) return false;
    return (Array.isArray(shiftLogs) ? shiftLogs : []).some((s) => {
      if (!s || (!s.voucher_id && !s.ledger_posted_at)) return false;
      const d = String(s?.shift_date || s?.date || '').slice(0, 10);
      return d && (!periodFrom || d >= periodFrom) && (!periodTo || d <= periodTo);
    });
  }, [isInbound, shiftLogs, periodFrom, periodTo]);

  // Ref giữ dữ liệu mới nhất để loadAndClassify KHÔNG bị re-trigger & mất dấu tích khi đổi Trạm mặc định hay refresh sau ghi sổ
  const latestCtxRef = useRef({});
  latestCtxRef.current = {
    companyId: userProfile?.company_id,
    stations,
    partners,
    creditCustomers,
    tankBaremTables,
    purchaseInvoices,
    allJournalEntries,
    defaultStationId,
    hasM16InPeriod,
    preselectedIds,
    preselectedInvoices,
  };

  const loadAndClassify = useCallback(async ({ usePreselectedOnly = false } = {}) => {
    setLoading(true);
    setBanner({ type: '', text: '' });
    setAiStatus('');
    setPostProgress({ done: 0, total: 0, ok: 0, failed: 0 });

    const ctx = latestCtxRef.current;

    try {
      let unposted = [];

      if (usePreselectedOnly && Array.isArray(ctx.preselectedInvoices) && ctx.preselectedInvoices.length > 0) {
        unposted = ctx.preselectedInvoices.filter(
          (inv) => String(inv?.accounting_status || 'UNPOSTED').toUpperCase() === 'UNPOSTED'
        );
      } else {
        const res = await fetchGdtInvoices({
          companyId: ctx.companyId,
          direction,
          periodFrom,
          periodTo,
          accountingStatus: 'UNPOSTED',
          page: 1,
          pageSize: isInbound ? 150 : 300,
        });

        if (res.error) {
          setBanner({ type: 'error', text: res.error });
          setPlans([]);
          return;
        }
        unposted = Array.isArray(res.data) ? res.data : [];
      }

      if (unposted.length === 0) {
        setPlans([]);
        return;
      }

      const historyByTax = isInbound
        ? buildSupplierAccountHistory(ctx.purchaseInvoices, ctx.allJournalEntries)
        : new Map();
      const serialRulesRes = !isInbound && ctx.companyId
        ? await fetchStationInvoiceSerials({ companyId: ctx.companyId })
        : { data: [] };
      const stationInvoiceSerials = Array.isArray(serialRulesRes?.data) ? serialRulesRes.data : [];
      const stationFallback = ctx.defaultStationId || ctx.stations?.[0]?.id || '';
      const preSet = new Set((ctx.preselectedIds || []).map(String));

      const localPlans = unposted.map((inv) => {
        const plan = isInbound
          ? classifyInboundInvoiceLocal(inv, {
              stations: ctx.stations,
              partners: ctx.partners,
              tankBaremTables: ctx.tankBaremTables,
              defaultStationId: stationFallback,
              historyByTax,
            })
          : classifyOutboundInvoiceLocal(inv, {
              stations: ctx.stations,
              partners: ctx.partners,
              b2bCustomers: ctx.creditCustomers,
              stationInvoiceSerials,
              defaultStationId: stationFallback,
              hasM16InPeriod: ctx.hasM16InPeriod,
            });
        // Tự động bỏ tích & chặn các hóa đơn 0 đ (điều chỉnh/thông tin không phát sinh tiền) để tránh báo lỗi thừa
        if (Number(inv.total_amount || 0) <= 0) {
          return {
            ...plan,
            selected: false,
            blocked: true,
            reason: 'Hóa đơn 0 đ (điều chỉnh/thông tin) — bỏ qua tự động, không ghi bút toán 0 đ.',
          };
        }
        // Chốt chặn an toàn: cấm hạch toán nhầm ký hiệu Hóa đơn BÁN RA của Hà Sơn Petro vào Hóa đơn MUA VÀO
        if (isInbound) {
          const sellerMst = String(inv.seller_tax_code || '').trim();
          const seriesUpper = String(inv.invoice_series || '').trim().toUpperCase();
          const isOwnOutboundSeries = /^(1?C26MHS|1?C26THS|1?C26MPT|1?C26MSP|1?C26MYY|1?C26MPA|1?C26MPB|1?C26MPC)$/.test(seriesUpper);
          if (sellerMst === '0317729257' || isOwnOutboundSeries) {
            return {
              ...plan,
              selected: false,
              blocked: true,
              reason: `CHẶN NHẦM CHIỀU: Ký hiệu ${seriesUpper || sellerMst} là Hóa đơn BÁN RA của Hà Sơn Petro — không được hạch toán vào Mua vào!`,
            };
          }
        }
        // Nếu người dùng đã chủ động tích chọn hóa đơn này ngoài bảng chính -> luôn giữ trạng thái tích chọn (trừ bị chặn TCT)
        if (!plan.blocked && preSet.has(String(inv.id))) {
          return { ...plan, selected: true };
        }
        return plan;
      });
      setPlans(localPlans);

      // Gọi Gemini AI phía server cho các hóa đơn mua vào cần AI tinh chỉnh
      if (isInbound) {
        const aiCandidates = localPlans.filter((p) => p.needsAi && !p.blocked);
        if (aiCandidates.length > 0) {
          setAiStatus(`Đang dùng Gemini AI phân tích thêm ${aiCandidates.length} hóa đơn dịch vụ...`);
          const payload = aiCandidates.slice(0, 50).map((p) => ({
            id: p.id,
            invoice_series: p.invoice.invoice_series,
            invoice_no: p.invoice.invoice_no,
            invoice_date: p.invoice.invoice_date,
            seller_name: p.invoice.seller_name,
            seller_tax_code: p.invoice.seller_tax_code,
            total_before_tax: p.invoice.total_before_tax,
            env_tax_amount: p.invoice.env_tax_amount,
            total_tax: p.invoice.total_tax,
            total_amount: p.invoice.total_amount,
            tct_status: p.invoice.tct_status,
            items_summary: buildInvoiceItemsSummary(p.invoice.items),
          }));
          const aiRes = await classifyGdtInvoicesWithAi(payload);
          if (aiRes?.ok && Array.isArray(aiRes.suggestions) && aiRes.suggestions.length > 0) {
            setPlans((prev) =>
              mergeAiClassifications(prev, aiRes.suggestions).map((row) =>
                !row.blocked && preSet.has(String(row.id)) ? { ...row, selected: true } : row
              )
            );
            setAiStatus(`Gemini AI (${aiRes.model || 'flash'}) đã phân loại xong ${aiRes.suggestions.length} hóa đơn.`);
          } else {
            setAiStatus('Đã áp dụng bộ luật kế toán chuẩn Hà Sơn Petro (chưa cần hoặc chưa kết nối Gemini).');
          }
        } else {
          setAiStatus('100% hóa đơn đã khớp luật chuẩn Hà Sơn Petro (xăng dầu 1561, phí NH 6428, lãi vay 635, dịch vụ 6427).');
        }
      }
    } catch (err) {
      console.error('[GdtBatchAutoPostModal] Lỗi nạp & phân loại hóa đơn:', err);
      setBanner({
        type: 'error',
        text: `Lỗi phân loại tự động: ${err?.message || 'Không xác định'}. Vui lòng tải lại hoặc thử lại.`,
      });
      setPlans([]);
    } finally {
      setLoading(false);
    }
  }, [direction, periodFrom, periodTo, isInbound]);

  useEffect(() => {
    if (!isOpen) return;
    const hasPre =
      Array.isArray(latestCtxRef.current.preselectedInvoices) &&
      latestCtxRef.current.preselectedInvoices.some(
        (inv) => String(inv?.accounting_status || 'UNPOSTED').toUpperCase() === 'UNPOSTED'
      );
    setOnlyPreselected(hasPre);
    loadAndClassify({ usePreselectedOnly: hasPre });
  }, [isOpen, loadAndClassify]);

  const updatePlan = (id, patch) => {
    setPlans((prev) =>
      prev.map((p) => {
        if (p.id !== id) return p;
        const next = { ...p, ...patch };
        if (isInbound && patch.posting_mode) {
          if (patch.posting_mode === 'INVENTORY_STOCK') {
            next.debit_account = '1561';
            next.tank_allocations = suggestTankAllocationsForInvoice(p.invoice, tankBaremTables, next.station_id);
          } else if (patch.posting_mode === 'ASSET_OR_TOOL') {
            next.asset_kind = next.debit_account === '211' ? 'ASSET' : 'TOOL';
            next.debit_account = next.asset_kind === 'ASSET' ? '211' : '242';
          } else if (next.debit_account === '1561' || next.debit_account === '211' || next.debit_account === '242') {
            next.debit_account = '6427';
          }
        }
        if (isInbound && patch.debit_account) {
          if (patch.debit_account === '1561') {
            next.posting_mode = 'INVENTORY_STOCK';
            next.tank_allocations = suggestTankAllocationsForInvoice(p.invoice, tankBaremTables, next.station_id);
          } else if (patch.debit_account === '211' || patch.debit_account === '213') {
            next.posting_mode = 'ASSET_OR_TOOL';
            next.asset_kind = 'ASSET';
            next.useful_months = patch.debit_account === '213' ? 36 : 60;
          } else if (patch.debit_account === '242') {
            next.posting_mode = 'ASSET_OR_TOOL';
            next.asset_kind = 'TOOL';
            next.useful_months = Number(next.useful_months || 0) >= 2 ? Number(next.useful_months) : 12;
          } else {
            next.posting_mode = 'SERVICE_EXPENSE';
          }
        }
        if (patch.station_id !== undefined && isInbound && next.posting_mode === 'INVENTORY_STOCK') {
          next.tank_allocations = suggestTankAllocationsForInvoice(p.invoice, tankBaremTables, patch.station_id);
        }
        return next;
      })
    );
  };

  const applyStationToAll = (newStationId) => {
    setDefaultStationId(newStationId);
    setPlans((prev) =>
      prev.map((p) => {
        if (p.postStatus === 'OK') return p;
        const next = { ...p, station_id: newStationId };
        if (isInbound && next.posting_mode === 'INVENTORY_STOCK') {
          next.tank_allocations = suggestTankAllocationsForInvoice(p.invoice, tankBaremTables, newStationId);
        }
        return next;
      })
    );
  };

  const selectedPlans = useMemo(
    () => plans.filter((p) => p.selected && !p.blocked && p.postStatus !== 'OK'),
    [plans]
  );

  const selectedTotalAmount = useMemo(
    () => selectedPlans.reduce((sum, p) => sum + Number(p.invoice?.total_amount || 0), 0),
    [selectedPlans]
  );

  const handleExecuteBatchPost = async () => {
    if (selectedPlans.length === 0) {
      setBanner({ type: 'error', text: 'Hãy tích chọn ít nhất 1 hóa đơn hợp lệ để hạch toán hàng loạt.' });
      return;
    }

    setPosting(true);
    setBanner({ type: '', text: '' });
    setPostProgress({ done: 0, total: selectedPlans.length, ok: 0, failed: 0 });

    const createdPartnerCache = new Map();
    const rowOutcomeMap = new Map();
    let okCount = 0;
    let failedCount = 0;
    let touchedTank = false;

    // 1. Chuẩn bị payload & tạo nhanh các đối tác còn thiếu 1 lần duy nhất
    const preparedEntries = [];
    for (let i = 0; i < selectedPlans.length; i += 1) {
      const p = selectedPlans[i];
      const inv = p.invoice;
      try {
        const useRetailPool = Boolean(
          !isInbound &&
            (p.pool_to_retail || p.is_retail_summary) &&
            String(p.debit_account || '').startsWith('131')
        );
        let resolvedPartnerId = useRetailPool
          ? p.retail_partner_id || ''
          : p.partner_id || p.individual_partner_id || '';
        const needsPartner = isInbound
          ? String(p.credit_account || '').startsWith('331')
          : String(p.debit_account || '').startsWith('131');

        if (needsPartner && !resolvedPartnerId && !useRetailPool) {
          const taxCode = String(isInbound ? inv.seller_tax_code : inv.buyer_tax_code || '').trim();
          const partnerName = String(isInbound ? inv.seller_name : inv.buyer_name || '').trim();
          const cacheKey = `${isInbound ? 'SUP' : 'CUS'}:${taxCode || partnerName}`;
          if (createdPartnerCache.has(cacheKey)) {
            resolvedPartnerId = createdPartnerCache.get(cacheKey);
          } else if (typeof quickCreatePartner === 'function' && partnerName) {
            const created = await quickCreatePartner({
              partner_code: taxCode || undefined,
              partner_name: partnerName,
              tax_code: taxCode || null,
              partner_type: isInbound ? 'SUPPLIER' : 'CUSTOMER',
              is_supplier: isInbound,
              is_customer: !isInbound,
            });
            resolvedPartnerId = created?.data?.id || created?.partner?.id || created?.id || '';
            if (resolvedPartnerId) createdPartnerCache.set(cacheKey, resolvedPartnerId);
          }
        }

        if (isInbound) {
          if (String(p.credit_account || '').startsWith('331') && !resolvedPartnerId) {
            throw new Error('Không có/không tạo được Nhà cung cấp theo MST cho TK 331.');
          }
          const cleanAllocs =
            p.posting_mode === 'INVENTORY_STOCK'
              ? (p.tank_allocations || [])
                  .filter((a) => a.tank_id && Number(a.actual_liters) > 0)
                  .map((a) => ({
                    tank_id: a.tank_id,
                    actual_liters: Number(a.actual_liters),
                    doc_liters: Number(a.actual_liters),
                    unit_price: Number(a.unit_price || 0),
                  }))
              : [];
          if (cleanAllocs.length > 0) touchedTank = true;

          const rawSubtotal = Number(inv.total_before_tax || 0);
          const rawEnvTax = Number(inv.env_tax_amount || 0);
          const rawVat = Number(inv.total_tax || 0);
          const rawTotal = Number(inv.total_amount || 0);
          const effectiveSubtotal =
            rawSubtotal > 0
              ? rawSubtotal
              : Math.max(0, Math.round((rawTotal - rawEnvTax - rawVat) * 100) / 100);

          preparedEntries.push({
            plan: p,
            resolvedPartnerId,
            payload: {
              gdt_invoice_id: inv.id,
              station_id: p.station_id || null,
              supplier_id: resolvedPartnerId || null,
              posting_mode: p.posting_mode,
              debit_account: p.debit_account,
              credit_account: p.credit_account,
              subtotal_amount: effectiveSubtotal,
              env_tax_amount: rawEnvTax,
              vat_amount: rawVat,
              total_amount: rawTotal,
              vat_group: Number(p.vat_group || 1),
              is_cit_deductible: p.is_cit_deductible !== false,
              tax_exclusion_reason: p.is_cit_deductible === false ? p.tax_exclusion_reason || 'Loại trừ chi phí B4' : null,
              description: p.description,
              tank_allocations: cleanAllocs,
              asset_kind: p.posting_mode === 'ASSET_OR_TOOL' ? p.asset_kind : undefined,
              useful_life_months: p.posting_mode === 'ASSET_OR_TOOL' && p.asset_kind === 'ASSET' ? Number(p.useful_months || 60) : undefined,
              allocation_months: p.posting_mode === 'ASSET_OR_TOOL' && p.asset_kind === 'TOOL' ? Number(p.useful_months || 12) : undefined,
              idempotency_key: `gdt-pi:${inv.id}:v${inv.version || 1}`,
            },
          });
        } else {
          if (!p.station_id) {
            throw new Error('Hạch toán doanh thu 5111 bắt buộc chọn Trạm xăng dầu.');
          }
          if (String(p.debit_account || '').startsWith('131') && !resolvedPartnerId && !useRetailPool) {
            throw new Error('Không có/không tạo được Khách hàng B2B theo MST cho TK 131.');
          }
          preparedEntries.push({
            plan: p,
            resolvedPartnerId,
            payload: {
              gdt_invoice_id: inv.id,
              station_id: p.station_id,
              customer_id: useRetailPool ? (p.retail_partner_id || null) : (resolvedPartnerId || null),
              use_retail_partner: useRetailPool,
              debit_account: p.debit_account,
              revenue_account: p.credit_account || '5111',
              description: p.description,
              post_cogs: false,
              cogs_amount: 0,
              idempotency_key: `gdt-si:${inv.id}:v${inv.version || 1}`,
            },
          });
        }
      } catch (err) {
        failedCount += 1;
        rowOutcomeMap.set(p.id, {
          postStatus: 'ERR',
          postMessage: err instanceof Error ? err.message : 'Lỗi chuẩn bị hạch toán',
        });
      }
    }

    // 2. Gom gửi theo từng lô qua Bulk RPC trong PostgreSQL (25 tờ Bán ra / 20 tờ Mua vào, timeout 60s ở Migration 036) -> nhanh gấp 15-20x & không chạm timeout
    const chunkSize = isInbound ? 20 : 25;
    let processedCount = failedCount;

    for (let start = 0; start < preparedEntries.length; start += chunkSize) {
      const chunk = preparedEntries.slice(start, start + chunkSize);
      const payloads = chunk.map((entry) => entry.payload);

      try {
        const batchRes = isInbound
          ? await postPurchaseBatchFromGdt(payloads)
          : await postSalesBatchFromGdt(payloads);

        const resultRows = Array.isArray(batchRes?.results) ? batchRes.results : [];
        const byGdtId = new Map(resultRows.map((r) => [String(r.gdt_invoice_id || ''), r]));

        for (const entry of chunk) {
          const r = byGdtId.get(String(entry.plan.id));
          if (r && r.ok) {
            okCount += 1;
            rowOutcomeMap.set(entry.plan.id, {
              selected: false,
              partner_id: entry.resolvedPartnerId || r.customer_id || entry.plan.partner_id,
              postStatus: 'OK',
              postMessage: r.voucher_no || 'POSTED',
            });
          } else {
            failedCount += 1;
            rowOutcomeMap.set(entry.plan.id, {
              postStatus: 'ERR',
              postMessage: r?.error || 'Lỗi ghi sổ trong lô',
            });
          }
          processedCount += 1;
        }
      } catch {
        // Fallback an toàn về RPC từng tờ nếu môi trường chưa cập nhật Migration 026
        for (const entry of chunk) {
          try {
            const singleRes = isInbound
              ? await postPurchaseFromGdt(entry.payload)
              : await postSalesFromGdt(entry.payload);
            okCount += 1;
            rowOutcomeMap.set(entry.plan.id, {
              selected: false,
              partner_id: entry.resolvedPartnerId || singleRes?.customer_id || entry.plan.partner_id,
              postStatus: 'OK',
              postMessage: singleRes?.voucher_no || 'POSTED',
            });
          } catch (singleErr) {
            failedCount += 1;
            rowOutcomeMap.set(entry.plan.id, {
              postStatus: 'ERR',
              postMessage: singleErr instanceof Error ? singleErr.message : 'Lỗi hạch toán',
            });
          }
          processedCount += 1;
        }
      }

      // Chỉ cập nhật thanh tiến độ gọn nhẹ mỗi lô (KHÔNG gọi setPlans từng dòng gây giật màn hình!)
      setPostProgress({
        done: processedCount,
        total: selectedPlans.length,
        ok: okCount,
        failed: failedCount,
      });
    }

    // 3. Cập nhật bảng kế hoạch ĐÚNG 1 LẦN DUY NHẤT khi hoàn tất -> mượt 100%!
    if (rowOutcomeMap.size > 0) {
      setPlans((prev) =>
        prev.map((row) => {
          const outcome = rowOutcomeMap.get(row.id);
          return outcome ? { ...row, ...outcome } : row;
        })
      );
    }

    await refreshAccountingPeriod?.({ silent: true });
    if (touchedTank || createdPartnerCache.size > 0) {
      await refreshStationInfrastructure?.();
    }
    setPosting(false);
    setBanner({
      type: failedCount > 0 ? 'warn' : 'success',
      text: `Hạch toán hàng loạt hoàn tất: thành công ${okCount}/${selectedPlans.length} hóa đơn${
        failedCount > 0 ? `, lỗi ${failedCount} tờ (xem chi tiết từng dòng)` : ''
      }.`,
    });
    onCompleted?.({ okCount, failedCount });
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[120] bg-slate-900/60 flex items-center justify-center p-3"
      onClick={() => !posting && onClose?.()}
    >
      <div
        className="bg-white rounded-xl border border-[var(--line)] shadow-2xl w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--line)] bg-[var(--surface-2)] flex items-center justify-between gap-3">
          <div>
            <div className="font-bold text-sm text-slate-900 flex items-center gap-2">
              <i className="ph ph-sparkle text-teal-600 text-lg" />
              AI Định khoản &amp; Hạch toán hàng loạt — {isInbound ? 'Hóa đơn Mua vào' : 'Hóa đơn Bán ra'} ({periodFrom} → {periodTo})
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {isInbound
                ? 'Áp dụng luật chuẩn Hà Sơn Petro (Xăng dầu 1561, Cước VC 1562, Thuê trạm 6417/242, Phí NH 6428, Lãi vay 635, Dịch vụ 6427) + Gemini AI.'
                : 'Dành cho các tháng quá khứ chưa có Chốt ca M16 (Cả Khách lẻ KHACH_LE & B2B đều treo Nợ 131 / Có 5111+33311; cấn trừ Tiền mặt 1111 & Sao kê QR 1121 sau).'}
            </div>
          </div>
          <button
            type="button"
            disabled={posting}
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-slate-200 flex items-center justify-center cursor-pointer disabled:opacity-40"
          >
            <i className="ph ph-x text-base" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-3 overflow-y-auto flex-1 text-xs">
          {!isInbound && hasM16InPeriod && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-300 text-rose-900 font-medium flex items-start gap-2">
              <i className="ph ph-warning-octagon text-rose-600 text-lg shrink-0 mt-0.5" />
              <div>
                <strong>Cảnh báo chống trùng doanh thu:</strong> Kỳ {periodFrom} → {periodTo} <strong>ĐÃ CÓ Chốt ca M16</strong>!
                Hệ thống đã tự bỏ tích các dòng bán lẻ để tránh ghi trùng doanh thu 5111 (chỉ dùng nút <strong>Ghép M16</strong> ngoài danh sách cho các dòng bán lẻ).
              </div>
            </div>
          )}

          {aiStatus && (
            <div className="p-2.5 rounded-lg bg-teal-50/80 border border-teal-200 text-teal-900 text-[11px] flex items-center gap-2">
              <i className="ph ph-robot text-teal-700 text-sm shrink-0" />
              <span>{aiStatus}</span>
            </div>
          )}

          {banner.text && (
            <div
              className={`p-2.5 rounded-lg border font-semibold ${
                banner.type === 'error'
                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                  : banner.type === 'warn'
                    ? 'bg-amber-50 border-amber-200 text-amber-900'
                    : 'bg-emerald-50 border-emerald-300 text-emerald-900'
              }`}
            >
              {banner.text}
            </div>
          )}

          {/* Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-slate-50 border border-[var(--line)]">
            <div className="flex flex-wrap items-center gap-2">
              <label className="font-semibold text-slate-700">Trạm mặc định:</label>
              <select
                value={defaultStationId}
                onChange={(e) => applyStationToAll(e.target.value)}
                disabled={posting}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--line)] bg-white text-xs"
              >
                <option value="">-- Văn phòng / Chung --</option>
                {(stations || []).map((st) => (
                  <option key={st.id} value={st.id}>
                    {(st.station_code || st.code) ? `${st.station_code || st.code} — ` : ''}
                    {st.station_name || st.name}
                  </option>
                ))}
              </select>
              {onlyPreselected && (
                <button
                  type="button"
                  disabled={posting || loading}
                  onClick={() => {
                    setOnlyPreselected(false);
                    loadAndClassify({ usePreselectedOnly: false });
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-indigo-300 bg-indigo-50 text-indigo-800 font-semibold hover:bg-indigo-100 cursor-pointer"
                >
                  Tải toàn bộ kỳ ({periodFrom} → {periodTo})
                </button>
              )}
              <button
                type="button"
                disabled={posting}
                onClick={() =>
                  setPlans((prev) =>
                    prev.map((p) => ({
                      ...p,
                      selected: !p.blocked && p.postStatus !== 'OK' && p.confidence === 'HIGH',
                    }))
                  )
                }
                className="px-2.5 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-800 font-semibold hover:bg-emerald-100 cursor-pointer"
              >
                Chỉ chọn Chắc chắn
              </button>
              <button
                type="button"
                disabled={posting}
                onClick={() =>
                  setPlans((prev) =>
                    prev.map((p) => ({ ...p, selected: !p.blocked && p.postStatus !== 'OK' }))
                  )
                }
                className="px-2.5 py-1.5 rounded-lg border border-[var(--line)] bg-white text-slate-700 font-semibold hover:bg-slate-100 cursor-pointer"
              >
                Chọn tất cả hợp lệ
              </button>
              <button
                type="button"
                disabled={posting}
                onClick={() => setPlans((prev) => prev.map((p) => ({ ...p, selected: false })))}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--line)] bg-white text-slate-600 font-semibold hover:bg-slate-100 cursor-pointer"
              >
                Bỏ chọn hết
              </button>
            </div>

            <div className="text-[11px] text-slate-700 font-semibold">
              Đã chọn: <strong className="text-teal-700">{selectedPlans.length}</strong>/{plans.length} tờ • Tổng tiền:{' '}
              <strong className="tabular-nums text-slate-900">{fmtVnd(selectedTotalAmount)}</strong>
            </div>
          </div>

          {/* Table */}
          <div className="border border-[var(--line)] rounded-lg overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-slate-100 text-slate-600 border-b border-[var(--line)]">
                <tr>
                  <th className="p-2 w-8 text-center">
                    <input
                      type="checkbox"
                      title="Chọn / Bỏ chọn tất cả hóa đơn hợp lệ"
                      disabled={posting || plans.filter((p) => !p.blocked && p.postStatus !== 'OK').length === 0}
                      checked={
                        plans.filter((p) => !p.blocked && p.postStatus !== 'OK').length > 0 &&
                        plans
                          .filter((p) => !p.blocked && p.postStatus !== 'OK')
                          .every((p) => p.selected)
                      }
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setPlans((prev) =>
                          prev.map((p) =>
                            p.blocked || p.postStatus === 'OK' ? p : { ...p, selected: checked }
                          )
                        );
                      }}
                    />
                  </th>
                  <th className="p-2 text-left">Hóa đơn &amp; Mặt hàng</th>
                  <th className="p-2 text-right">Tổng tiền</th>
                  <th className="p-2 text-left">TK Nợ</th>
                  <th className="p-2 text-left">TK Có</th>
                  <th className="p-2 text-left">{isInbound ? 'Trạm / Bồn & VAT' : 'Trạm hạch toán'}</th>
                  <th className="p-2 text-left">Đánh giá &amp; Trạng thái</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-slate-500">
                      Đang nạp danh sách hóa đơn chưa hạch toán &amp; chạy phân loại tự động...
                    </td>
                  </tr>
                ) : plans.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-slate-500">
                      Không còn hóa đơn nào ở trạng thái Chưa hạch toán trong kỳ {periodFrom} → {periodTo}.
                    </td>
                  </tr>
                ) : (
                  plans.map((p) => {
                    const inv = p.invoice;
                    const badge = CONF_BADGE[p.confidence] || CONF_BADGE.MEDIUM;
                    const itemsPreview = buildInvoiceItemsSummary(inv.items);
                    const doneOk = p.postStatus === 'OK';

                    return (
                      <tr
                        key={p.id}
                        className={`${
                          doneOk
                            ? 'bg-emerald-50/40'
                            : p.postStatus === 'ERR'
                              ? 'bg-rose-50/50'
                              : p.confidence === 'REVIEW'
                                ? 'bg-amber-50/40'
                                : 'hover:bg-slate-50/70'
                        }`}
                      >
                        <td className="p-2 text-center align-top">
                          <input
                            type="checkbox"
                            disabled={posting || p.blocked || doneOk}
                            checked={Boolean(p.selected)}
                            onChange={(e) => updatePlan(p.id, { selected: e.target.checked })}
                          />
                        </td>
                        <td className="p-2 align-top max-w-[260px]">
                          <div className="font-mono font-bold text-slate-900">
                            {inv.invoice_series}/{inv.invoice_no}{' '}
                            <span className="font-normal text-slate-500">({inv.invoice_date})</span>
                          </div>
                          <div className="font-semibold text-slate-700 truncate">
                            {isInbound ? inv.seller_name : inv.buyer_name || 'Khách lẻ tổng hợp'}
                          </div>
                          <div className="text-[10px] text-slate-500 flex items-center gap-1 flex-wrap">
                            <span className="font-mono">
                              MST: {isInbound ? inv.seller_tax_code : inv.buyer_tax_code || '—'}
                            </span>
                            {!isInbound && p.customer_tier === 'CONTRACT_B2B' && (
                              <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200/80 font-semibold">
                                Hợp đồng B2B
                              </span>
                            )}
                            {!isInbound && p.customer_tier === 'WALKIN_INVOICE' && p.pool_to_retail && (
                              <span className="px-1.5 py-0.5 rounded bg-teal-50 text-teal-700 border border-teal-200/80 font-semibold">
                                Vãng lai → KHACH_LE
                              </span>
                            )}
                            {!isInbound && p.customer_tier === 'WALKIN_INVOICE' && !p.pool_to_retail && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200/80 font-semibold">
                                Treo 131 riêng
                              </span>
                            )}
                            {!isInbound && p.customer_tier === 'RETAIL_NO_INVOICE' && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold">
                                Bán lẻ → KHACH_LE
                              </span>
                            )}
                            {!isInbound && p.customer_tier === 'WALKIN_INVOICE' && !posting && !doneOk && !p.blocked && (
                              <button
                                type="button"
                                onClick={() => {
                                  const nextPool = !p.pool_to_retail;
                                  updatePlan(p.id, {
                                    pool_to_retail: nextPool,
                                    partner_id: nextPool
                                      ? p.retail_partner_id || ''
                                      : p.individual_partner_id || '',
                                    partner_missing: nextPool ? false : !p.individual_partner_id,
                                  });
                                }}
                                className="px-1.5 py-0.5 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 font-semibold cursor-pointer"
                              >
                                {p.pool_to_retail ? 'Đổi sang 131 riêng' : 'Gom về KHACH_LE'}
                              </button>
                            )}
                            {p.partner_missing && !p.pool_to_retail && !p.is_retail_summary && (
                              <span className="px-1 rounded bg-sky-100 text-sky-800 font-semibold">
                                Tự tạo đối tác
                              </span>
                            )}
                          </div>
                          {itemsPreview && (
                            <div className="text-[11px] text-teal-800 truncate mt-0.5" title={itemsPreview}>
                              • {itemsPreview}
                            </div>
                          )}
                        </td>
                        <td className="p-2 align-top text-right tabular-nums whitespace-nowrap">
                          <div className="font-bold text-slate-900">{fmtVnd(inv.total_amount)}</div>
                          <div className="text-[10px] text-slate-500">
                            VAT: {fmtVnd(inv.total_tax)}
                            {Number(inv.env_tax_amount || 0) > 0 ? ` • BVMT: ${fmtVnd(inv.env_tax_amount)}` : ''}
                          </div>
                        </td>
                        <td className="p-2 align-top space-y-1">
                          {isInbound ? (
                            <>
                              <select
                                value={p.debit_account}
                                disabled={posting || p.blocked || doneOk}
                                onChange={(e) => updatePlan(p.id, { debit_account: e.target.value })}
                                className="px-2 py-1 rounded border border-[var(--line)] bg-white font-mono text-[11px] max-w-[185px]"
                              >
                                {!INBOUND_DEBIT_CODE_SET.has(String(p.debit_account || '')) && p.debit_account && (
                                  <option value={p.debit_account}>{p.debit_account} — Tài khoản tùy chỉnh</option>
                                )}
                                {INBOUND_DEBIT_OPTIONS.map((opt) => (
                                  <option key={opt.code} value={opt.code}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                              {['242', '211', '213'].includes(String(p.debit_account || '')) && (
                                <div className="flex items-center gap-1 text-[10px] text-slate-700">
                                  <span>Phân bổ/KH:</span>
                                  <input
                                    type="number"
                                    min={1}
                                    max={240}
                                    value={p.useful_months || 12}
                                    disabled={posting || p.blocked || doneOk}
                                    onChange={(e) =>
                                      updatePlan(p.id, { useful_months: Math.max(1, Number(e.target.value) || 12) })
                                    }
                                    className="w-12 px-1.5 py-0.5 rounded border border-[var(--line)] bg-white font-mono text-[11px] text-right"
                                  />
                                  <span>tháng</span>
                                </div>
                              )}
                            </>
                          ) : (
                            <select
                              value={p.debit_account}
                              disabled={posting || p.blocked || doneOk}
                              onChange={(e) => updatePlan(p.id, { debit_account: e.target.value })}
                              className="px-2 py-1 rounded border border-[var(--line)] bg-white font-mono text-[11px]"
                            >
                              <option value="131">131 — Công nợ (B2B / KHACH_LE)</option>
                              <optgroup label="Quỹ tiền mặt (1111)">
                                {paymentAccounts.cashSafes.map((c) => (
                                  <option key={c.code} value={c.code}>
                                    {c.label}
                                  </option>
                                ))}
                                <option value="1111">1111 — Tiền mặt (chung)</option>
                              </optgroup>
                              <optgroup label="Tài khoản Ngân hàng (1121)">
                                {paymentAccounts.bankAccounts.map((b) => (
                                  <option key={b.code} value={b.code}>
                                    {b.label}
                                  </option>
                                ))}
                                <option value="1121">1121 — Ngân hàng (chung)</option>
                              </optgroup>
                            </select>
                          )}
                        </td>
                        <td className="p-2 align-top">
                          {isInbound ? (
                            <select
                              value={p.credit_account}
                              disabled={posting || p.blocked || doneOk}
                              onChange={(e) => updatePlan(p.id, { credit_account: e.target.value })}
                              className="px-2 py-1 rounded border border-[var(--line)] bg-white font-mono text-[11px]"
                            >
                              <option value="331">331 — Phải trả NCC</option>
                              <optgroup label="Tài khoản Ngân hàng (1121)">
                                {paymentAccounts.bankAccounts.map((b) => (
                                  <option key={b.code} value={b.code}>
                                    {b.label}
                                  </option>
                                ))}
                                <option value="1121">1121 — CK ngay (chung)</option>
                              </optgroup>
                              <optgroup label="Quỹ tiền mặt (1111)">
                                {paymentAccounts.cashSafes.map((c) => (
                                  <option key={c.code} value={c.code}>
                                    {c.label}
                                  </option>
                                ))}
                                <option value="1111">1111 — Tiền mặt (chung)</option>
                              </optgroup>
                              <optgroup label="Tạm ứng / Phải trả khác">
                                <option value="141">141 — Tạm ứng NV</option>
                                <option value="335">335 — Chi phí phải trả</option>
                                {paymentAccounts.customPayablesAndAdvances.map((acc) => (
                                  <option key={acc.code} value={acc.code}>
                                    {acc.label}
                                  </option>
                                ))}
                              </optgroup>
                            </select>
                          ) : (
                            <span className="inline-block px-2 py-1 rounded bg-slate-100 font-mono text-[11px] font-bold text-slate-800">
                              5111 + 33311
                            </span>
                          )}
                        </td>
                        <td className="p-2 align-top space-y-1">
                          <select
                            value={p.station_id}
                            disabled={posting || p.blocked || doneOk}
                            onChange={(e) => updatePlan(p.id, { station_id: e.target.value })}
                            className="w-full px-2 py-1 rounded border border-[var(--line)] bg-white text-[11px]"
                          >
                            <option value="">-- Văn phòng / Chung --</option>
                            {(stations || []).map((st) => (
                              <option key={st.id} value={st.id}>
                                {st.station_code || st.code || st.station_name || st.name}
                              </option>
                            ))}
                          </select>
                          {isInbound && (
                            <div className="flex items-center gap-1.5">
                              <select
                                value={p.vat_group}
                                disabled={posting || p.blocked || doneOk}
                                onChange={(e) => updatePlan(p.id, { vat_group: Number(e.target.value) })}
                                className="px-1.5 py-0.5 rounded border border-[var(--line)] bg-white text-[10px]"
                              >
                                <option value={1}>VAT Nhóm 1 (KT)</option>
                                <option value={2}>VAT Nhóm 2 (Không KT)</option>
                                <option value={3}>VAT Nhóm 3 (Phân bổ)</option>
                                <option value={5}>VAT Nhóm 5 (Loại 01)</option>
                              </select>
                              <label className="inline-flex items-center gap-1 text-[10px] text-slate-600 cursor-pointer">
                                <input
                                  type="checkbox"
                                  disabled={posting || p.blocked || doneOk}
                                  checked={p.is_cit_deductible !== false}
                                  onChange={(e) => updatePlan(p.id, { is_cit_deductible: e.target.checked })}
                                />
                                <span>Được trừ TNDN</span>
                              </label>
                            </div>
                          )}
                          {isInbound && p.posting_mode === 'INVENTORY_STOCK' && (
                            <div className="text-[10px] text-emerald-700 font-medium">
                              {p.tank_allocations?.length > 0
                                ? `Tự nhập bồn: ${p.tank_allocations.map((a) => `${a.fuel_name} (${a.actual_liters.toLocaleString('vi-VN')}L)`).join(', ')}`
                                : 'Chưa tự khớp được bồn (vẫn ghi Nợ 1561)'}
                            </div>
                          )}
                        </td>
                        <td className="p-2 align-top max-w-[230px]">
                          <span className={`inline-block px-1.5 py-0.5 rounded border text-[10px] font-bold ${badge.cls}`}>
                            {badge.label}
                          </span>
                          <div className="text-[11px] text-slate-600 mt-0.5">{p.reason}</div>
                          {p.postStatus === 'OK' && (
                            <div className="text-[11px] font-bold text-emerald-700 mt-0.5">
                              ✓ Đã ghi sổ ({p.postMessage})
                            </div>
                          )}
                          {p.postStatus === 'ERR' && (
                            <div className="text-[11px] font-bold text-rose-700 mt-0.5">
                              ✕ {p.postMessage}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[var(--line)] bg-[var(--surface-2)] flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-slate-600">
            {posting
              ? `Đang hạch toán ${postProgress.done}/${postProgress.total} hóa đơn (Thành công: ${postProgress.ok}, Lỗi: ${postProgress.failed})...`
              : 'Mọi bút toán đều ghi qua RPC Sổ cái TT99 có kiểm soát cân Nợ/Có, khóa sổ & chống trùng.'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={posting}
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-[var(--line)] bg-white hover:bg-slate-100 cursor-pointer disabled:opacity-40"
            >
              Đóng
            </button>
            <button
              type="button"
              disabled={posting || loading || selectedPlans.length === 0}
              onClick={handleExecuteBatchPost}
              className="px-4 py-2 rounded-lg text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
            >
              <i className="ph ph-check-circle text-sm" />
              <span>
                {posting
                  ? `Đang ghi sổ (${postProgress.done}/${postProgress.total})...`
                  : `Hạch toán hàng loạt (${selectedPlans.length} tờ)`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
