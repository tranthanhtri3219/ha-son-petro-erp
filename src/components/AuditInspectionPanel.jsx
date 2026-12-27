import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { useData } from '../contexts/DataContext';
import { runComprehensiveAudit } from '../utils/auditInspectionEngine';
import MisaReportParamBar from './MisaReportParamBar';
import VoucherDetailEditModal from './VoucherDetailEditModal';
import { isSupabaseMode } from '../utils/dataMode';

const fmtVnd = (n) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')} ₫`;

const STATUS_STYLE = {
  ERROR: {
    badge: 'bg-rose-50 text-rose-700 border-rose-200',
    dot: 'bg-rose-500',
    border: 'border-rose-200/80',
    icon: 'ph-x-circle text-rose-600',
  },
  WARNING: {
    badge: 'bg-amber-50 text-amber-800 border-amber-200',
    dot: 'bg-amber-500',
    border: 'border-amber-200/80',
    icon: 'ph-warning-circle text-amber-600',
  },
  INFO: {
    badge: 'bg-sky-50 text-sky-700 border-sky-200',
    dot: 'bg-sky-500',
    border: 'border-sky-200/80',
    icon: 'ph-info text-sky-600',
  },
  PASS: {
    badge: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    dot: 'bg-emerald-500',
    border: 'border-slate-200/80',
    icon: 'ph-check-circle text-emerald-600',
  },
};

function canOpenVoucherModal(item) {
  if (!item) return false;
  if (item.voucherId) return true;
  const d = String(item.docNo || '').trim().toUpperCase();
  if (!d) return false;
  return /^(PT|PC|BC|BN|PNK|PXK|BH|MH|NVK|KC|GV|HD|CD)-/.test(d);
}

export default function AuditInspectionPanel() {
  const {
    allJournalEntries = [],
    openingBalances = {},
    purchaseInvoices = [],
    salesInvoices = [],
    partners = [],
    stations = [],
    requests = [],
    cashDeposits = [],
    systemConfig = {},
    companyId,
    supabase,
    refreshData,
  } = useData();

  const [dateFrom, setDateFrom] = useState('2026-01-01');
  const [dateTo, setDateTo] = useState('2026-12-31');
  const [stationFilter, setStationFilter] = useState('ALL');
  const [groupFilter, setGroupFilter] = useState('ALL'); // 'ALL' | 'ISSUES' | 'A' | 'B' | 'C' | 'D'
  const [expandedIds, setExpandedIds] = useState(() => new Set(['A1', 'A2', 'B1', 'B2', 'C1', 'C3', 'D3']));
  const [draftVouchers, setDraftVouchers] = useState([]);
  const [liveGdtInvoices, setLiveGdtInvoices] = useState([]);
  const [loadingLive, setLoadingLive] = useState(false);
  const [scanVersion, setScanVersion] = useState(0);
  const [editVoucherTarget, setEditVoucherTarget] = useState(null);

  const loadLiveAuditData = useCallback(async () => {
    if (!isSupabaseMode() || !supabase || !companyId) return;
    setLoadingLive(true);
    try {
      const [draftRes, gdtRes] = await Promise.all([
        supabase
          .from('vouchers')
          .select('id,voucher_no,voucher_date,status,total_amount,partner_id,station_id,source_module,description')
          .eq('company_id', companyId)
          .eq('status', 'DRAFT')
          .order('voucher_date', { ascending: false })
          .limit(500),
        (async () => {
          const all = [];
          const PAGE = 1000;
          let from = 0;
          for (let i = 0; i < 20; i += 1) {
            let q = supabase
              .from('gdt_invoices')
              .select('id,direction,invoice_series,invoice_no,invoice_date,seller_name,buyer_name,total_amount,tct_status,accounting_status,linked_voucher_id')
              .eq('company_id', companyId)
              .order('invoice_date', { ascending: false })
              .range(from, from + PAGE - 1);
            if (dateFrom) q = q.gte('invoice_date', dateFrom);
            if (dateTo) q = q.lte('invoice_date', dateTo);
            const { data, error } = await q;
            if (error || !data || data.length === 0) break;
            all.push(...data);
            if (data.length < PAGE) break;
            from += PAGE;
          }
          return all;
        })(),
      ]);
      setDraftVouchers(Array.isArray(draftRes?.data) ? draftRes.data : []);
      setLiveGdtInvoices(Array.isArray(gdtRes) ? gdtRes : []);
    } catch (err) {
      console.warn('[AuditInspectionPanel] loadLiveAuditData error:', err);
    } finally {
      setLoadingLive(false);
    }
  }, [supabase, companyId, dateFrom, dateTo]);

  useEffect(() => {
    loadLiveAuditData();
  }, [loadLiveAuditData, scanVersion]);

  const nonCashThreshold = Number(systemConfig?.taxRules?.nonCashThreshold || 5000000);

  const report = useMemo(
    () =>
      runComprehensiveAudit({
        dateFrom,
        dateTo,
        stationFilter,
        allJournalEntries,
        draftVouchers,
        gdtInvoices: liveGdtInvoices,
        purchaseInvoices,
        salesInvoices,
        openingBalances,
        partners,
        stations,
        requests,
        cashDeposits,
        nonCashThreshold,
      }),
    [
      dateFrom,
      dateTo,
      stationFilter,
      allJournalEntries,
      draftVouchers,
      liveGdtInvoices,
      purchaseInvoices,
      salesInvoices,
      openingBalances,
      partners,
      stations,
      requests,
      cashDeposits,
      nonCashThreshold,
    ]
  );

  const visibleChecks = useMemo(() => {
    if (groupFilter === 'ALL') return report.checks;
    if (groupFilter === 'ISSUES') return report.checks.filter((c) => c.status !== 'PASS');
    return report.checks.filter((c) => c.group === groupFilter);
  }, [report.checks, groupFilter]);

  const toggleExpand = (id) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const expandAllIssues = () => {
    setExpandedIds(new Set(report.checks.filter((c) => c.status !== 'PASS').map((c) => c.id)));
  };

  const handleExportExcel = () => {
    const wb = XLSX.utils.book_new();
    const summaryRows = report.checks.map((c) => ({
      'Mã chốt': c.id,
      'Nhóm kiểm toán': c.groupLabel,
      'Nội dung kiểm tra': c.title,
      'Trạng thái': c.statusLabel,
      'Số mục phát hiện': c.offendingDocs.length,
      'Kết luận tóm tắt': c.summary,
      'Hướng dẫn khắc phục': c.fixGuide,
    }));
    const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
    wsSummary['!cols'] = [{ wch: 10 }, { wch: 24 }, { wch: 48 }, { wch: 14 }, { wch: 16 }, { wch: 52 }, { wch: 52 }];
    XLSX.utils.book_append_sheet(wb, wsSummary, '1_Tong_Hop_15_Chot');

    const detailRows = [];
    report.checks.forEach((c) => {
      c.offendingDocs.forEach((d) => {
        detailRows.push({
          'Mã chốt': c.id,
          'Nhóm': c.groupLabel,
          'Trạng thái': c.statusLabel,
          'Ngày': d.date || '',
          'Số CT / TK': d.docNo || '',
          'Đối tượng / Nội dung': d.party || '',
          'Số tiền / Lệch (VNĐ)': Number(d.amount || 0),
          'Chi tiết phát hiện': d.reason || '',
        });
      });
    });
    const wsDetail = XLSX.utils.json_to_sheet(
      detailRows.length > 0
        ? detailRows
        : [{ 'Mã chốt': 'PASS', 'Chi tiết phát hiện': 'Không có sai lệch trọng yếu trong kỳ kiểm toán.' }]
    );
    wsDetail['!cols'] = [{ wch: 10 }, { wch: 22 }, { wch: 12 }, { wch: 13 }, { wch: 20 }, { wch: 30 }, { wch: 18 }, { wch: 64 }];
    XLSX.utils.book_append_sheet(wb, wsDetail, '2_Chi_Tiet_Sai_Lech');

    XLSX.writeFile(wb, `Bien_Ban_Kiem_Toan_HSP_${dateFrom}_${dateTo}.xlsx`);
  };

  return (
    <div className="space-y-4">
      {/* Thanh tham số kiểm toán kiểu MISA */}
      <MisaReportParamBar
        title="Tham số Kiểm toán"
        dateFrom={dateFrom}
        dateTo={dateTo}
        onDateChange={(f, t) => {
          setDateFrom(f);
          setDateTo(t);
        }}
        stationFilter={stationFilter}
        onStationChange={setStationFilter}
        stations={stations}
        onReset={() => {
          setDateFrom('2026-01-01');
          setDateTo('2026-12-31');
          setStationFilter('ALL');
          setGroupFilter('ALL');
        }}
        extraRight={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={loadingLive}
              onClick={async () => {
                await refreshData?.();
                setScanVersion((v) => v + 1);
              }}
              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-teal-700 hover:bg-teal-800 text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <i className={`ph ${loadingLive ? 'ph-spinner animate-spin' : 'ph-arrows-clockwise'}`} />
              {loadingLive ? 'Đang quét Supabase...' : 'Quét lại (15 chốt)'}
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center gap-1.5 cursor-pointer"
            >
              <i className="ph ph-file-xls" />
              Xuất Biên bản (.xlsx)
            </button>
          </div>
        }
      />

      {/* 4 KPI Tổng quan kiểm toán */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl p-4 shadow-[0_2px_12px_-4px_rgba(15,23,42,0.06)] border border-slate-100">
          <div className="text-[11px] font-bold text-slate-500 uppercase">Phạm vi quét Kiểm toán</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-extrabold text-slate-900 font-mono">{report.totalCount}</span>
            <span className="text-xs font-semibold text-slate-500">chốt chặn TT99 & Thuế</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Đã rà soát <strong className="text-slate-700">{report.scannedEntryCount.toLocaleString('vi-VN')}</strong> bút toán •{' '}
            <strong className="text-slate-700">{liveGdtInvoices.length.toLocaleString('vi-VN')}</strong> HĐ GDT
          </div>
        </div>

        <div className="bg-white rounded-2xl p-4 shadow-[0_2px_12px_-4px_rgba(15,23,42,0.06)] border border-emerald-100">
          <div className="text-[11px] font-bold text-emerald-700 uppercase">Đạt chuẩn (PASS)</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-extrabold text-emerald-700 font-mono">{report.passedCount}</span>
            <span className="text-xs font-semibold text-emerald-600">/ {report.totalCount} chốt</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500">Sổ cái & đối chiếu khớp sạch</div>
        </div>

        <div className="bg-white rounded-2xl p-4 shadow-[0_2px_12px_-4px_rgba(15,23,42,0.06)] border border-amber-100">
          <div className="text-[11px] font-bold text-amber-700 uppercase">Cảnh báo / Lưu ý Thuế</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-extrabold text-amber-700 font-mono">{report.warningCount}</span>
            <span className="text-xs font-semibold text-amber-600">chốt cần rà soát</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500">Rủi ro thanh tra thuế / chênh lệch đối chiếu</div>
        </div>

        <div className="bg-white rounded-2xl p-4 shadow-[0_2px_12px_-4px_rgba(15,23,42,0.06)] border border-rose-100">
          <div className="text-[11px] font-bold text-rose-700 uppercase">Lỗi đỏ (Cần sửa ngay)</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-extrabold text-rose-700 font-mono">{report.errorCount}</span>
            <span className="text-xs font-semibold text-rose-600">chốt trọng yếu</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500">Bấm trực tiếp số chứng từ bên dưới để sửa MISA</div>
        </div>
      </div>

      {/* Bộ lọc nhóm 4 trụ cột Kiểm toán */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'ALL', label: `Tất cả (${report.totalCount})` },
            { id: 'ISSUES', label: `Chỉ Lỗi & Cảnh báo (${report.errorCount + report.warningCount})` },
            { id: 'A', label: 'Nhóm A: Sổ cái & Chứng từ' },
            { id: 'B', label: 'Nhóm B: Tiền mặt & Ngân hàng' },
            { id: 'C', label: 'Nhóm C: Thuế GTGT & Công nợ' },
            { id: 'D', label: 'Nhóm D: TNDN & Kho xăng dầu' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setGroupFilter(tab.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                groupFilter === tab.id
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={expandAllIssues}
            className="text-teal-700 hover:underline font-semibold cursor-pointer"
          >
            Mở hết mục lỗi
          </button>
          <span className="text-slate-300">|</span>
          <button
            type="button"
            onClick={() => setExpandedIds(new Set())}
            className="text-slate-500 hover:underline font-semibold cursor-pointer"
          >
            Thu gọn tất cả
          </button>
        </div>
      </div>

      {/* Danh sách 15 Chốt kiểm toán */}
      <div className="space-y-2.5">
        {visibleChecks.map((check) => {
          const st = STATUS_STYLE[check.status] || STATUS_STYLE.PASS;
          const isOpen = expandedIds.has(check.id);
          return (
            <div
              key={check.id}
              className={`bg-white rounded-2xl border ${st.border} shadow-[0_2px_8px_-4px_rgba(15,23,42,0.05)] overflow-hidden`}
            >
              <button
                type="button"
                onClick={() => toggleExpand(check.id)}
                className="w-full text-left px-4 py-3.5 flex items-start sm:items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors cursor-pointer"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <i className={`ph-fill ${st.icon} text-lg mt-0.5 shrink-0`} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-slate-900">{check.title}</span>
                      <span className={`px-2 py-0.5 text-[10px] font-bold rounded-full border ${st.badge}`}>
                        {check.statusLabel}
                      </span>
                      {check.offendingDocs.length > 0 && (
                        <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-slate-100 text-slate-700 font-mono">
                          {check.offendingDocs.length} mục
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-600 mt-0.5">{check.summary}</p>
                  </div>
                </div>
                <i
                  className={`ph ${isOpen ? 'ph-caret-up' : 'ph-caret-down'} text-slate-400 text-base shrink-0 mt-1 sm:mt-0`}
                />
              </button>

              {isOpen && (
                <div className="px-4 pb-4 pt-1 border-t border-slate-100 space-y-3 bg-slate-50/40">
                  <div className="px-3 py-2 rounded-xl bg-teal-50/70 border border-teal-100 text-xs text-teal-900 flex items-start gap-2">
                    <i className="ph ph-lightbulb text-teal-700 text-sm mt-0.5 shrink-0" />
                    <div>
                      <strong className="font-bold">Hướng dẫn Kiểm toán xử lý: </strong>
                      <span>{check.fixGuide}</span>
                    </div>
                  </div>

                  {check.offendingDocs.length === 0 ? (
                    <div className="text-xs text-emerald-700 font-semibold py-2 px-1 flex items-center gap-1.5">
                      <i className="ph ph-seal-check text-base" />
                      Không ghi nhận chứng từ / dòng dữ liệu bất thường nào ở chốt này.
                    </div>
                  ) : (
                    <div className="overflow-x-auto bg-white rounded-xl border border-slate-200/80">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-50 text-slate-600 border-b border-slate-200/80">
                          <tr>
                            <th className="py-2 px-3 text-left font-bold whitespace-nowrap">Ngày</th>
                            <th className="py-2 px-3 text-left font-bold whitespace-nowrap">Số CT / Tài khoản</th>
                            <th className="py-2 px-3 text-left font-bold">Đối tượng / Nội dung</th>
                            <th className="py-2 px-3 text-right font-bold whitespace-nowrap">Số tiền / Lệch</th>
                            <th className="py-2 px-3 text-left font-bold">Chi tiết phát hiện</th>
                            <th className="py-2 px-3 text-right font-bold whitespace-nowrap">Xử lý</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {check.offendingDocs.map((item, idx) => {
                            const clickable = canOpenVoucherModal(item);
                            return (
                              <tr key={`${check.id}-${idx}-${item.docNo}`} className="hover:bg-slate-50/80">
                                <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">{item.date || '—'}</td>
                                <td className="py-2 px-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                                  {clickable ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditVoucherTarget({ id: item.voucherId || null, no: item.docNo })
                                      }
                                      className="text-teal-700 hover:underline cursor-pointer"
                                    >
                                      {item.docNo}
                                    </button>
                                  ) : (
                                    item.docNo
                                  )}
                                </td>
                                <td className="py-2 px-3 text-slate-700 max-w-[220px] truncate" title={item.party}>
                                  {item.party || '—'}
                                </td>
                                <td className="py-2 px-3 text-right font-mono font-bold text-rose-700 whitespace-nowrap">
                                  {Number(item.amount || 0) > 0
                                    ? check.id === 'D3' && item.reason.includes('Lít')
                                      ? `${Number(item.amount).toLocaleString('vi-VN')} L`
                                      : fmtVnd(item.amount)
                                    : '—'}
                                </td>
                                <td className="py-2 px-3 text-slate-600">{item.reason}</td>
                                <td className="py-2 px-3 text-right whitespace-nowrap">
                                  {clickable ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditVoucherTarget({ id: item.voucherId || null, no: item.docNo })
                                      }
                                      className="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 font-semibold text-[11px] cursor-pointer"
                                    >
                                      Bỏ ghi / Sửa
                                    </button>
                                  ) : (
                                    <span className="text-[11px] text-slate-400">Đối chiếu</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Modal MISA Bỏ ghi / Sửa / Ghi sổ lại 1 chạm ngay từ kết quả Kiểm toán */}
      <VoucherDetailEditModal
        isOpen={Boolean(editVoucherTarget)}
        voucherId={editVoucherTarget?.id || null}
        voucherNo={editVoucherTarget?.no || null}
        onClose={() => setEditVoucherTarget(null)}
        onChanged={async () => {
          await refreshData?.();
          setScanVersion((v) => v + 1);
        }}
      />
    </div>
  );
}
