/**
 * auditInspectionEngine.js — Động cơ Kiểm toán & Rà soát Sổ sách Chuyên sâu (15 Chốt Chặn TT99 & Thanh Tra Thuế)
 * Hỗ trợ quét linh hoạt theo khoảng ngày bất kỳ (Từ ngày -> Đến ngày: Cả năm / Quý / Tháng / Tùy chọn) và theo Trạm.
 * Thuần tính toán (pure engine), tách rời hoàn toàn khỏi DataContext.jsx.
 */
import { STANDARD_FUELS } from './fuelMatcher.js';
import { normalizeFuelKey } from './cogsEngine.js';

const fmtVnd = (n) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')} ₫`;

function toDateStr(raw) {
  return String(raw || '').trim().slice(0, 10);
}

function inRange(dateStr, fromDate, toDate) {
  const d = toDateStr(dateStr);
  if (!d) return false;
  if (fromDate && d < fromDate) return false;
  if (toDate && d > toDate) return false;
  return true;
}

function getOpeningAccNet(openingBalances, accPrefixOrExact, exact = true) {
  const list = Array.isArray(openingBalances?.accounts)
    ? openingBalances.accounts
    : Array.isArray(openingBalances)
      ? openingBalances
      : [];
  return list.reduce((sum, a) => {
    const code = String(a?.account_code || a?.accountCode || '').trim();
    const matched = exact ? code === accPrefixOrExact : code.startsWith(accPrefixOrExact);
    if (!matched) return sum;
    return sum + Number(a?.opening_debit ?? a?.debitOpening ?? 0) - Number(a?.opening_credit ?? a?.creditOpening ?? 0);
  }, 0);
}

function getDebitAmt(e) {
  if (!e) return 0;
  if (e.debit_amount !== undefined && e.debit_amount !== null) return Number(e.debit_amount || 0);
  return String(e.debit_account || '').trim() ? Number(e.amount || 0) : 0;
}

function getCreditAmt(e) {
  if (!e) return 0;
  if (e.credit_amount !== undefined && e.credit_amount !== null) return Number(e.credit_amount || 0);
  return String(e.credit_account || '').trim() ? Number(e.amount || 0) : 0;
}

function buildStatusLabel(status) {
  if (status === 'ERROR') return 'Lỗi đỏ';
  if (status === 'WARNING') return 'Cảnh báo';
  if (status === 'INFO') return 'Lưu ý';
  return 'Đạt chuẩn';
}

export function runComprehensiveAudit({
  dateFrom = '2026-01-01',
  dateTo = '2026-12-31',
  stationFilter = 'ALL', // 'ALL' | station.id | station_code
  allJournalEntries = [],
  draftVouchers = [],
  gdtInvoices = [],
  purchaseInvoices = [],
  salesInvoices = [],
  openingBalances = {},
  partners = [],
  stations = [],
  requests = [],
  cashDeposits = [],
  nonCashThreshold = 5000000,
} = {}) {
  const safeStations = Array.isArray(stations) ? stations : [];
  const selectedStation =
    stationFilter && stationFilter !== 'ALL'
      ? safeStations.find(
          (s) => String(s.id) === String(stationFilter) || String(s.station_code || s.code) === String(stationFilter)
        )
      : null;

  const matchStation = (row) => {
    if (!stationFilter || stationFilter === 'ALL') return true;
    if (stationFilter === 'VP') {
      return !row?.station_id && (!row?.station_code || String(row.station_code).toUpperCase() === 'VP');
    }
    if (selectedStation) {
      return (
        (row?.station_id && String(row.station_id) === String(selectedStation.id)) ||
        (row?.station_code && String(row.station_code).toUpperCase() === String(selectedStation.station_code || selectedStation.code || '').toUpperCase())
      );
    }
    return String(row?.station_code || '').toUpperCase() === String(stationFilter).toUpperCase();
  };

  const partnerMap = new Map();
  (Array.isArray(partners) ? partners : []).forEach((p) => {
    if (p?.id) partnerMap.set(String(p.id), p);
  });
  const resolvePartnerName = (pid, fallback = '') => {
    if (pid && partnerMap.has(String(pid))) {
      const p = partnerMap.get(String(pid));
      return p.partner_name || p.name || p.short_name || p.partner_code || fallback;
    }
    return fallback || '—';
  };

  // Lọc toàn bộ bút toán POSTED hợp lệ
  const allActiveEntries = (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter((e) => {
    if (!e || e.is_cancelled) return false;
    const st = String(e.doc_status || e.status || 'POSTED').toUpperCase();
    return st !== 'CANCELLED' && st !== 'VOID' && st !== 'DRAFT';
  });

  const periodEntries = allActiveEntries.filter((e) => inRange(e.entry_date, dateFrom, dateTo) && matchStation(e));
  const beforePeriodEntries = allActiveEntries.filter((e) => {
    const d = toDateStr(e.entry_date);
    return d && dateFrom && d < dateFrom && matchStation(e);
  });

  const checks = [];

  // =========================================================================
  // NHÓM A — CÂN ĐỐI SỔ CÁI & CHỨNG TỪ (4 CHỐT)
  // =========================================================================

  // A1: Cân đối Tổng Nợ = Tổng Có toàn kỳ & từng chứng từ
  {
    let totalDr = 0;
    let totalCr = 0;
    const byVoucher = new Map();
    periodEntries.forEach((e) => {
      const dr = getDebitAmt(e);
      const cr = getCreditAmt(e);
      totalDr += dr;
      totalCr += cr;
      const vNo = String(e.voucher_no || e.id);
      const cur = byVoucher.get(vNo) || { voucherNo: vNo, voucherId: e.voucher_id || null, date: e.entry_date, dr: 0, cr: 0, party: resolvePartnerName(e.partner_id, e.partner_name) };
      cur.dr += dr;
      cur.cr += cr;
      byVoucher.set(vNo, cur);
    });
    const offending = [];
    byVoucher.forEach((v) => {
      const diff = Math.abs(v.dr - v.cr);
      if (diff > 1) {
        offending.push({
          docNo: v.voucherNo,
          voucherId: v.voucherId,
          date: v.date,
          party: v.party,
          amount: diff,
          reason: `Lệch cân đối Nợ (${fmtVnd(v.dr)}) ≠ Có (${fmtVnd(v.cr)})`,
        });
      }
    });
    const totalDiff = Math.abs(totalDr - totalCr);
    const status = totalDiff > 1 || offending.length > 0 ? 'ERROR' : 'PASS';
    checks.push({
      id: 'A1',
      group: 'A',
      groupLabel: 'Sổ cái & Chứng từ',
      title: 'A1. Cân đối Bảng CĐPS (Tổng Nợ = Tổng Có)',
      status,
      statusLabel: buildStatusLabel(status),
      summary:
        status === 'PASS'
          ? `Cân đối tuyệt đối ${fmtVnd(totalDr)} trên ${byVoucher.size.toLocaleString('vi-VN')} chứng từ (${periodEntries.length.toLocaleString('vi-VN')} dòng bút toán).`
          : `Phát hiện ${offending.length} chứng từ mất cân đối, tổng lệch ${fmtVnd(totalDiff)}.`,
      offendingDocs: offending,
      fixGuide: 'Bấm vào số chứng từ bị lệch để Bỏ ghi và sửa lại dòng Nợ/Có cho cân bằng.',
    });
  }

  // A2: Chứng từ Nháp (DRAFT — chưa ghi sổ) còn treo
  {
    const periodDrafts = (Array.isArray(draftVouchers) ? draftVouchers : []).filter(
      (v) => v && String(v.status || '').toUpperCase() === 'DRAFT' && inRange(v.voucher_date, dateFrom, dateTo) && matchStation(v)
    );
    const offending = periodDrafts.map((v) => ({
      docNo: v.voucher_no,
      voucherId: v.id,
      date: v.voucher_date,
      party: resolvePartnerName(v.partner_id, v.source_module),
      amount: Number(v.total_amount || 0),
      reason: `Chứng từ đang ở trạng thái Chưa ghi sổ (DRAFT) — không lên BCTC/Sổ cái. ${v.description || ''}`,
    }));
    const status = offending.length > 0 ? 'ERROR' : 'PASS';
    checks.push({
      id: 'A2',
      group: 'A',
      groupLabel: 'Sổ cái & Chứng từ',
      title: 'A2. Chứng từ Chưa ghi sổ (DRAFT) còn treo',
      status,
      statusLabel: buildStatusLabel(status),
      summary:
        status === 'PASS'
          ? 'Không có chứng từ nháp (DRAFT) nào bị bỏ quên trong kỳ.'
          : `Còn ${offending.length} chứng từ đang Bỏ ghi (DRAFT) chưa Ghi sổ lại hoặc chưa Xóa.`,
      offendingDocs: offending,
      fixGuide: 'Bấm trực tiếp số chứng từ để mở Modal MISA → chọn "Lưu & Ghi sổ lại" hoặc "Xóa chứng từ".',
    });
  }

  // A3: Bút toán nghi hạch toán trùng lặp (trùng ngày + số tiền + cặp TK Nợ/Có + đối tác)
  {
    const sigMap = new Map();
    periodEntries.forEach((e) => {
      const dr = String(e.debit_account || '').trim();
      const cr = String(e.credit_account || '').trim();
      const amt = Math.round(Number(e.amount || 0));
      // Bỏ qua các giao dịch nhỏ lẻ hoặc bán lẻ gộp cùng ngày khác số chứng từ bình thường
      if (amt <= 0) return;
      // Chỉ cảnh báo trùng trên chứng từ Ngân hàng (BC/BN), Tiền mặt (PT/PC), Chi phí (641/642/635/331)
      const isWatchAcc =
        dr.startsWith('112') || cr.startsWith('112') || dr.startsWith('111') || cr.startsWith('111') ||
        dr.startsWith('331') || cr.startsWith('331') || dr.startsWith('642') || dr.startsWith('635');
      if (!isWatchAcc) return;
      const sig = `${toDateStr(e.entry_date)}|${dr}|${cr}|${amt}|${String(e.partner_id || '')}`;
      const list = sigMap.get(sig) || [];
      list.push(e);
      sigMap.set(sig, list);
    });
    const offending = [];
    sigMap.forEach((list) => {
      if (list.length < 2) return;
      // Loại trừ phí chuyển khoản NH nhỏ (< 100k) có thể trùng nhiều lệnh cùng ngày
      if (Number(list[0].amount || 0) < 100000 && String(list[0].debit_account || '').startsWith('6427')) return;
      // Loại trừ nếu khác mã tham chiếu sao kê [Ref: ...]
      const refs = new Set(
        list.map((x) => {
          const m = String(x.description || '').match(/\[Ref:\s*([^\]]+)\]/i);
          return m ? m[1].trim() : '';
        }).filter(Boolean)
      );
      if (refs.size === list.length) return;
      list.slice(1).forEach((dup) => {
        offending.push({
          docNo: dup.voucher_no,
          voucherId: dup.voucher_id || null,
          date: dup.entry_date,
          party: resolvePartnerName(dup.partner_id, dup.partner_name),
          amount: Number(dup.amount || 0),
          reason: `Nghi trùng với ${list[0].voucher_no} (cùng ngày ${dup.entry_date}, cùng TK ${dup.debit_account}/${dup.credit_account}, cùng số tiền)`,
        });
      });
    });
    const status = offending.length > 0 ? 'WARNING' : 'PASS';
    checks.push({
      id: 'A3',
      group: 'A',
      groupLabel: 'Sổ cái & Chứng từ',
      title: 'A3. Bút toán nghi hạch toán trùng (Ngân hàng / Tiền mặt / Chi phí)',
      status,
      statusLabel: buildStatusLabel(status),
      summary:
        status === 'PASS'
          ? 'Không phát hiện cặp giao dịch trùng ngày, trùng số tiền và trùng tài khoản.'
          : `Phát hiện ${offending.length} bút toán nghi ghi trùng cần kiểm tra lại.`,
      offendingDocs: offending.slice(0, 50),
      fixGuide: 'Kiểm tra nội dung 2 chứng từ cùng ngày/cùng số tiền; nếu bị ghi đúp, bấm vào số chứng từ → Bỏ ghi → Xóa chứng từ.',
    });
  }

  // A4: Tính hợp lệ định khoản (TK Nợ = TK Có, thiếu TK, số tiền <= 0)
  {
    const offending = [];
    periodEntries.forEach((e) => {
      const dr = String(e.debit_account || '').trim();
      const cr = String(e.credit_account || '').trim();
      const amt = Number(e.amount || 0);
      if (!dr || !cr || dr === cr || amt <= 0) {
        offending.push({
          docNo: e.voucher_no || e.id,
          voucherId: e.voucher_id || null,
          date: e.entry_date,
          party: resolvePartnerName(e.partner_id, e.partner_name),
          amount: amt,
          reason: !dr || !cr ? 'Thiếu TK Nợ hoặc TK Có' : dr === cr ? `TK Nợ trùng TK Có (${dr})` : 'Số tiền ≤ 0',
        });
      }
    });
    const status = offending.length > 0 ? 'ERROR' : 'PASS';
    checks.push({
      id: 'A4',
      group: 'A',
      groupLabel: 'Sổ cái & Chứng từ',
      title: 'A4. Tính hợp lệ định khoản kép (TK Nợ / TK Có / Số tiền)',
      status,
      statusLabel: buildStatusLabel(status),
      summary:
        status === 'PASS'
          ? `100% trong số ${periodEntries.length.toLocaleString('vi-VN')} dòng bút toán hợp lệ định khoản kép.`
          : `Có ${offending.length} dòng bút toán sai cấu trúc định khoản.`,
      offendingDocs: offending,
      fixGuide: 'Bấm vào số chứng từ để Bỏ ghi và chọn lại TK Nợ/Có hợp lệ.',
    });
  }

  // =========================================================================
  // NHÓM B — TIỀN MẶT, NGÂN HÀNG & TIỀN ĐANG CHUYỂN (3 CHỐT)
  // =========================================================================

  const scanDailyNegativeAccounts = (prefix) => {
    const accSet = new Set();
    const openList = Array.isArray(openingBalances?.accounts) ? openingBalances.accounts : [];
    openList.forEach((a) => {
      const c = String(a?.account_code || a?.accountCode || '').trim();
      if (c.startsWith(prefix)) accSet.add(c);
    });
    allActiveEntries.forEach((e) => {
      const dr = String(e.debit_account || '').trim();
      const cr = String(e.credit_account || '').trim();
      if (dr.startsWith(prefix)) accSet.add(dr);
      if (cr.startsWith(prefix)) accSet.add(cr);
    });

    const offending = [];
    const closingByAcc = [];
    accSet.forEach((acc) => {
      let running = getOpeningAccNet(openingBalances, acc, true);
      beforePeriodEntries.forEach((e) => {
        if (e.debit_account === acc) running += getDebitAmt(e);
        if (e.credit_account === acc) running -= getCreditAmt(e);
      });
      const byDay = new Map();
      periodEntries.forEach((e) => {
        if (e.debit_account !== acc && e.credit_account !== acc) return;
        const d = toDateStr(e.entry_date);
        const cur = byDay.get(d) || { dr: 0, cr: 0, lastOut: null };
        if (e.debit_account === acc) cur.dr += getDebitAmt(e);
        if (e.credit_account === acc) {
          cur.cr += getCreditAmt(e);
          cur.lastOut = e;
        }
        byDay.set(d, cur);
      });
      Array.from(byDay.keys())
        .sort()
        .forEach((d) => {
          const dayObj = byDay.get(d);
          running += dayObj.dr - dayObj.cr;
          if (running < -1) {
            offending.push({
              docNo: dayObj.lastOut?.voucher_no || acc,
              voucherId: dayObj.lastOut?.voucher_id || null,
              date: d,
              party: acc,
              amount: Math.abs(running),
              reason: `Tài khoản ${acc} âm ${fmtVnd(Math.abs(running))} vào cuối ngày ${d}`,
            });
          }
        });
      closingByAcc.push({ acc, closing: running });
    });
    return { offending, closingByAcc };
  };

  // B1: Âm quỹ tiền mặt theo ngày (1111-*)
  const cashScan = scanDailyNegativeAccounts('111');
  {
    const totalCashClosing = cashScan.closingByAcc.reduce((s, x) => s + x.closing, 0);
    const status = cashScan.offending.length > 0 ? 'ERROR' : 'PASS';
    checks.push({
      id: 'B1',
      group: 'B',
      groupLabel: 'Tiền mặt & Ngân hàng',
      title: 'B1. Kiểm soát Âm Quỹ Tiền Mặt theo ngày (TK 1111*)',
      status,
      statusLabel: buildStatusLabel(status),
      summary:
        status === 'PASS'
          ? `Không có ngày nào âm quỹ tiền mặt. Tồn quỹ cuối kỳ: ${fmtVnd(totalCashClosing)}.`
          : `Phát hiện ${cashScan.offending.length} ngày bị âm quỹ tiền mặt!`,
      offendingDocs: cashScan.offending.slice(0, 40),
      fixGuide: 'Kiểm tra lại thứ tự ngày Phiếu Thu / Phiếu Chi hoặc chốt thu tiền mặt Khách lẻ (131 → 1111) trước ngày chi.',
    });
  }

  // B2: Âm tài khoản ngân hàng theo ngày (1121-*)
  const bankScan = scanDailyNegativeAccounts('112');
  {
    const totalBankClosing = bankScan.closingByAcc.reduce((s, x) => s + x.closing, 0);
    const status = bankScan.offending.length > 0 ? 'ERROR' : 'PASS';
    checks.push({
      id: 'B2',
      group: 'B',
      groupLabel: 'Tiền mặt & Ngân hàng',
      title: 'B2. Kiểm soát Âm Số dư Ngân hàng theo ngày (TK 1121*)',
      status,
      statusLabel: buildStatusLabel(status),
      summary:
        status === 'PASS'
          ? `Tất cả ${bankScan.closingByAcc.length} TK ngân hàng đều dương trong kỳ. Tổng dư cuối kỳ: ${fmtVnd(totalBankClosing)}.`
          : `Phát hiện ${bankScan.offending.length} ngày âm số dư ngân hàng (nghi sót đầu thu sao kê hoặc sai số dư đầu kỳ)!`,
      offendingDocs: bankScan.offending.slice(0, 40),
      fixGuide: 'Đối chiếu số dư đầu kỳ 1121 và kiểm tra đã nạp đủ sao kê Báo Có (tiền vào) của ngân hàng bị âm chưa.',
    });
  }

  // B3: Tiền đang chuyển nội bộ (TK 113 ≠ 0) & Lệnh nộp tiền chờ xác nhận
  {
    let bal113 = getOpeningAccNet(openingBalances, '113', false);
    allActiveEntries.forEach((e) => {
      const d = toDateStr(e.entry_date);
      if (dateTo && d > dateTo) return;
      if (String(e.debit_account || '').startsWith('113')) bal113 += getDebitAmt(e);
      if (String(e.credit_account || '').startsWith('113')) bal113 -= getCreditAmt(e);
    });
    const pendingDeps = (Array.isArray(cashDeposits) ? cashDeposits : []).filter(
      (d) => d && d.status === 'PENDING_CONFIRM' && inRange(d.deposit_date, dateFrom, dateTo) && matchStation(d)
    );
    const offending = [];
    if (Math.abs(bal113) > 1000) {
      offending.push({
        docNo: 'TK-113',
        date: dateTo,
        party: 'Tiền đang chuyển nội bộ (113)',
        amount: Math.abs(bal113),
        reason:
          bal113 > 0
            ? `TK 113 còn dư Nợ ${fmtVnd(bal113)} — đã ghi lệnh chuyển đi nhưng chưa nạp sao kê ngân hàng nhận về!`
            : `TK 113 còn dư Có ${fmtVnd(Math.abs(bal113))} — đã ghi nhận về nhưng thiếu sao kê ngân hàng chuyển đi!`,
      });
    }
    pendingDeps.forEach((d) => {
      offending.push({
        docNo: d.voucher_no || `NOP-${d.deposit_date}`,
        date: d.deposit_date,
        party: d.station_code || 'Trạm xăng',
        amount: Number(d.amount || 0),
        reason: 'Lệnh nộp tiền mặt trạm đang chờ Kế toán xác nhận (PENDING_CONFIRM)',
      });
    });
    const status = Math.abs(bal113) > 1000 ? 'WARNING' : pendingDeps.length > 0 ? 'WARNING' : 'PASS';
    checks.push({
      id: 'B3',
      group: 'B',
      groupLabel: 'Tiền mặt & Ngân hàng',
      title: 'B3. Đối chiếu TK 113 (Luân chuyển nội bộ) & Tiền nộp trạm chờ duyệt',
      status,
      statusLabel: buildStatusLabel(status),
      summary:
        status === 'PASS'
          ? 'TK 113 cân bằng 0 ₫ và không có lệnh nộp tiền trạm bị treo.'
          : `TK 113 đang lệch ${fmtVnd(bal113)}${pendingDeps.length > 0 ? ` • ${pendingDeps.length} lệnh nộp trạm chờ xác nhận` : ''}.`,
      offendingDocs: offending,
      fixGuide: 'Nạp đủ sao kê cả 2 đầu ngân hàng (MB, ACB, Shinhan) để các lệnh chuyển tiền nội bộ qua TK 113 tự triệt tiêu về 0 ₫.',
    });
  }

  // =========================================================================
  // NHÓM C — THUẾ GTGT, HĐĐT GDT & CÔNG NỢ (4 CHỐT)
  // =========================================================================

  // C1: Kho HĐĐT GDT còn hóa đơn hợp lệ chưa hạch toán (UNPOSTED) hoặc HĐ Hủy/Thay thế vẫn đang POSTED
  {
    const periodGdt = (Array.isArray(gdtInvoices) ? gdtInvoices : []).filter((g) => inRange(g.invoice_date, dateFrom, dateTo));
    const offending = [];
    let unpostedCnt = 0;
    let blockedPostedCnt = 0;
    periodGdt.forEach((g) => {
      const tct = String(g.tct_status || '').toUpperCase();
      const isBlocked = ['CANCELLED', 'REPLACED', '5', '6'].includes(tct);
      const acct = String(g.accounting_status || 'UNPOSTED').toUpperCase();
      if (!isBlocked && acct === 'UNPOSTED') {
        unpostedCnt += 1;
        offending.push({
          docNo: `${g.invoice_series ? `${g.invoice_series}/` : ''}${g.invoice_no}`,
          voucherId: null,
          date: g.invoice_date,
          party: g.direction === 'INBOUND' ? g.seller_name : g.buyer_name || 'Khách lẻ',
          amount: Number(g.total_amount || 0),
          reason: `HĐ ${g.direction === 'INBOUND' ? 'Mua vào' : 'Bán ra'} hợp lệ nhưng CHƯA hạch toán (UNPOSTED)`,
        });
      } else if (isBlocked && acct === 'POSTED') {
        blockedPostedCnt += 1;
        offending.push({
          docNo: `${g.invoice_series ? `${g.invoice_series}/` : ''}${g.invoice_no}`,
          voucherId: g.linked_voucher_id || null,
          date: g.invoice_date,
          party: g.direction === 'INBOUND' ? g.seller_name : g.buyer_name || 'Khách lẻ',
          amount: Number(g.total_amount || 0),
          reason: `NGUY HIỂM: HĐ đã ${tct} trên Cổng Thuế nhưng vẫn đang ghi sổ (POSTED)!`,
        });
      }
    });
    const status = blockedPostedCnt > 0 ? 'ERROR' : unpostedCnt > 0 ? 'WARNING' : 'PASS';
    checks.push({
      id: 'C1',
      group: 'C',
      groupLabel: 'Thuế GTGT & Công nợ',
      title: 'C1. Đối chiếu Kho HĐĐT Tổng Cục Thuế (Sót hạch toán / HĐ Hủy vẫn ghi sổ)',
      status,
      statusLabel: buildStatusLabel(status),
      summary:
        periodGdt.length === 0
          ? 'Chưa tải danh sách Kho HĐĐT cho kỳ lọc (mở mục Sổ sách & HĐĐT để đồng bộ).'
          : status === 'PASS'
            ? `100% hóa đơn hợp lệ (${periodGdt.length} tờ) trong kỳ đã được xử lý sạch, 0 hóa đơn hủy bị ghi sổ.`
            : `${blockedPostedCnt} HĐ Hủy/Thay thế đang bị ghi sổ • ${unpostedCnt} HĐ hợp lệ còn chưa hạch toán.`,
      offendingDocs: offending.slice(0, 60),
      fixGuide: 'Vào Sổ sách & HĐĐT → lọc "Chưa hạch toán" để ghi sổ nốt; nếu có HĐ Hủy đang POSTED thì bấm "Bỏ ghi" ngay.',
    });
  }

  // C2: Khớp Doanh thu Sổ cái (5111) ↔ Hóa đơn bán ra & Thuế GTGT đầu ra (33311)
  {
    const glRev511 = periodEntries.reduce((s, e) => {
      if (String(e.credit_account || '').startsWith('511')) return s + getCreditAmt(e);
      if (String(e.debit_account || '').startsWith('511') && !String(e.credit_account || '').startsWith('911')) return s - getDebitAmt(e);
      return s;
    }, 0);
    const glVatOut = periodEntries.reduce((s, e) => {
      if (String(e.credit_account || '').startsWith('33311')) return s + getCreditAmt(e);
      return s;
    }, 0);
    const validSales = (Array.isArray(salesInvoices) ? salesInvoices : []).filter(
      (inv) =>
        inv &&
        !['CANCELLED', 'VOID', 'REVERSED'].includes(String(inv.status || '').toUpperCase()) &&
        inRange(inv.invoice_date, dateFrom, dateTo) &&
        matchStation(inv)
    );
    const invRev = validSales.reduce(
      (s, inv) => s + Number(inv.subtotal_amount ?? inv.pre_tax_amount ?? 0) + Number(inv.env_tax_amount || 0),
      0
    );
    const invVat = validSales.reduce((s, inv) => s + Number(inv.vat_amount ?? inv.tax_amount ?? 0), 0);
    const revDiff = Math.abs(glRev511 - invRev);
    const vatDiff = Math.abs(glVatOut - invVat);
    const offending = [];
    if (revDiff > 1000) {
      offending.push({
        docNo: 'TK-5111',
        date: dateTo,
        party: 'Đối chiếu Doanh thu',
        amount: revDiff,
        reason: `Sổ Cái 5111 (${fmtVnd(glRev511)}) ≠ Bảng kê HĐ bán ra (${fmtVnd(invRev)})`,
      });
    }
    if (vatDiff > 1000) {
      offending.push({
        docNo: 'TK-33311',
        date: dateTo,
        party: 'Đối chiếu VAT đầu ra',
        amount: vatDiff,
        reason: `Sổ Cái 33311 (${fmtVnd(glVatOut)}) ≠ Thuế VAT HĐ bán ra (${fmtVnd(invVat)})`,
      });
    }
    const status = offending.length > 0 ? 'WARNING' : 'PASS';
    checks.push({
      id: 'C2',
      group: 'C',
      groupLabel: 'Thuế GTGT & Công nợ',
      title: 'C2. Đối chiếu Doanh thu (5111) & Thuế GTGT đầu ra (33311) ↔ HĐ Bán ra',
      status,
      statusLabel: buildStatusLabel(status),
      summary:
        status === 'PASS'
          ? `Khớp 100%: Doanh thu ${fmtVnd(glRev511)} | Thuế GTGT đầu ra ${fmtVnd(glVatOut)} (${validSales.length} HĐ).`
          : `Chênh lệch Doanh thu ${fmtVnd(revDiff)} | Chênh lệch VAT đầu ra ${fmtVnd(vatDiff)}.`,
      offendingDocs: offending,
      fixGuide: 'Kiểm tra các bút toán hạch toán tay vào 5111/33311 không gắn hóa đơn hoặc hóa đơn bán ra có thuế BVMT chưa khớp.',
    });
  }

  // C3: Công nợ 131 / 331 thiếu Đối tượng + Dư bất thường (NCC 331 dư Nợ / KH 131 dư Có)
  {
    const missingPartnerDocs = [];
    const arByPartner = new Map();
    const apByPartner = new Map();

    allActiveEntries.forEach((e) => {
      const d = toDateStr(e.entry_date);
      if (dateTo && d > dateTo) return;
      const dr = String(e.debit_account || '').trim();
      const cr = String(e.credit_account || '').trim();
      const pid = e.partner_id ? String(e.partner_id) : '';

      if (inRange(d, dateFrom, dateTo) && matchStation(e)) {
        if ((dr === '131' || cr === '131' || dr === '331' || cr === '331') && !pid) {
          missingPartnerDocs.push({
            docNo: e.voucher_no,
            voucherId: e.voucher_id || null,
            date: d,
            party: `Thiếu đối tượng (${dr}/${cr})`,
            amount: Number(e.amount || 0),
            reason: `Bút toán dùng TK công nợ (${dr}/${cr}) nhưng chưa gắn Khách hàng / NCC — gây lệch sổ chi tiết!`,
          });
        }
      }

      if (pid) {
        if (dr === '131') arByPartner.set(pid, (arByPartner.get(pid) || 0) + getDebitAmt(e));
        if (cr === '131') arByPartner.set(pid, (arByPartner.get(pid) || 0) - getCreditAmt(e));
        if (cr === '331') apByPartner.set(pid, (apByPartner.get(pid) || 0) + getCreditAmt(e));
        if (dr === '331') apByPartner.set(pid, (apByPartner.get(pid) || 0) - getDebitAmt(e));
      }
    });

    const abnormalDebt = [];
    apByPartner.forEach((netCr, pid) => {
      // NCC 331 dư Nợ lớn (> 500k) => đã chuyển tiền nhưng thiếu hóa đơn đầu vào!
      if (netCr < -500000) {
        abnormalDebt.push({
          docNo: 'TK-331',
          date: dateTo,
          party: resolvePartnerName(pid),
          amount: Math.abs(netCr),
          reason: `NCC dư Nợ 331 (${fmtVnd(Math.abs(netCr))}) — đã thanh toán/tạm ứng nhưng chưa có hóa đơn đầu vào tương ứng (hoặc thiếu số dư đầu kỳ 331)`,
        });
      }
    });
    arByPartner.forEach((netDr, pid) => {
      const pObj = partnerMap.get(pid);
      if (String(pObj?.partner_code || '').toUpperCase() === 'KHACH_LE') return;
      if (netDr < -500000) {
        abnormalDebt.push({
          docNo: 'TK-131',
          date: dateTo,
          party: resolvePartnerName(pid),
          amount: Math.abs(netDr),
          reason: `KH dư Có 131 (${fmtVnd(Math.abs(netDr))}) — khách trả trước / trả thừa hoặc chưa xuất hóa đơn / thiếu dư đầu kỳ 131`,
        });
      }
    });

    const offending = [...missingPartnerDocs.slice(0, 30), ...abnormalDebt.slice(0, 30)];
    const status = missingPartnerDocs.length > 0 ? 'ERROR' : abnormalDebt.length > 0 ? 'WARNING' : 'PASS';
    checks.push({
      id: 'C3',
      group: 'C',
      groupLabel: 'Thuế GTGT & Công nợ',
      title: 'C3. Công nợ 131/331 thiếu Đối tượng & Dư bất thường (NCC dư Nợ / KH dư Có)',
      status,
      statusLabel: buildStatusLabel(status),
      summary:
        status === 'PASS'
          ? '100% bút toán 131/331 đã gắn đủ đối tượng, không có dư công nợ ngược bất thường.'
          : `${missingPartnerDocs.length} bút toán thiếu Đối tượng • ${abnormalDebt.length} đối tác dư ngược chiều (trả trước/thiếu hóa đơn).`,
      offendingDocs: offending,
      fixGuide: 'Bấm trực tiếp chứng từ thiếu đối tượng để Bỏ ghi & chọn NCC/KH; với NCC dư Nợ 331 hãy kiểm tra xem đã nhập đủ hóa đơn mua vào chưa.',
    });
  }

  // C4: Đối soát Cổ đông & BCC (1388 / 3388) + Tạm ứng 141 quá hạn
  {
    const specialBalances = [];
    const bal1388 = new Map();
    const bal3388 = new Map();
    allActiveEntries.forEach((e) => {
      const d = toDateStr(e.entry_date);
      if (dateTo && d > dateTo) return;
      const dr = String(e.debit_account || '').trim();
      const cr = String(e.credit_account || '').trim();
      const pid = String(e.partner_id || 'UNASSIGNED');
      if (dr.startsWith('1388')) bal1388.set(pid, (bal1388.get(pid) || 0) + getDebitAmt(e));
      if (cr.startsWith('1388')) bal1388.set(pid, (bal1388.get(pid) || 0) - getCreditAmt(e));
      if (cr.startsWith('3388')) bal3388.set(pid, (bal3388.get(pid) || 0) + getCreditAmt(e));
      if (dr.startsWith('3388')) bal3388.set(pid, (bal3388.get(pid) || 0) - getDebitAmt(e));
    });
    bal1388.forEach((val, pid) => {
      if (Math.abs(val) > 1000) {
        specialBalances.push({
          docNo: 'TK-1388',
          date: dateTo,
          party: pid === 'UNASSIGNED' ? 'Chưa gắn đối tượng (1388)' : resolvePartnerName(pid),
          amount: Math.abs(val),
          reason: `Số dư Phải thu khác (1388): ${fmtVnd(val)} — kiểm tra đối soát cổ đông rút / vốn BCC`,
        });
      }
    });
    bal3388.forEach((val, pid) => {
      if (Math.abs(val) > 1000) {
        specialBalances.push({
          docNo: 'TK-3388',
          date: dateTo,
          party: pid === 'UNASSIGNED' ? 'Chưa gắn đối tượng (3388)' : resolvePartnerName(pid),
          amount: Math.abs(val),
          reason: `Số dư Phải trả khác (3388): ${fmtVnd(val)} — kiểm tra cổ đông nộp vốn / mượn tạm`,
        });
      }
    });
    const overdueAdvances = (Array.isArray(requests) ? requests : []).filter((r) => {
      if (!r || r.request_type !== 'ADVANCE' || !['APPROVED', 'PAID'].includes(r.status)) return false;
      const dt = toDateStr(r.approved_at || r.created_at);
      if (!dt || !dateTo) return false;
      const diffDays = Math.floor((new Date(`${dateTo}T00:00:00`) - new Date(`${dt}T00:00:00`)) / 86400000);
      return diffDays > 15;
    });
    overdueAdvances.forEach((r) => {
      specialBalances.push({
        docNo: r.request_code || 'TU-141',
        date: toDateStr(r.created_at),
        party: r.requester_name || 'Nhân viên',
        amount: Number(r.amount || 0),
        reason: `Khoản tạm ứng 141 quá hạn 15 ngày chưa lập Hoàn ứng (Mẫu 04-TT)`,
      });
    });
    const hasUnassigned = specialBalances.some((x) => x.party.includes('Chưa gắn'));
    const status = hasUnassigned || overdueAdvances.length > 0 ? 'WARNING' : specialBalances.length > 0 ? 'INFO' : 'PASS';
    checks.push({
      id: 'C4',
      group: 'C',
      groupLabel: 'Thuế GTGT & Công nợ',
      title: 'C4. Đối soát 1388/3388 (Cổ đông & BCC) và Tạm ứng 141 quá hạn',
      status,
      statusLabel: buildStatusLabel(status),
      summary:
        specialBalances.length === 0
          ? 'Không có số dư treo 1388/3388 hoặc tạm ứng 141 quá hạn.'
          : `Đang theo dõi ${specialBalances.length} khoản dư 1388/3388 & tạm ứng 141 (cần đối chiếu biên bản cuối kỳ).`,
      offendingDocs: specialBalances,
      fixGuide: 'Đảm bảo mọi giao dịch rút/nộp của Cổ đông (CD-LONG, CD-PHUONG) và BCC (Hồng Vân) đều gắn đúng đối tượng để tách bạch tiền rạch ròi.',
    });
  }

  // =========================================================================
  // NHÓM D — RỦI RO THANH TRA THUẾ TNDN & KHO XĂNG DẦU (4 CHỐT)
  // =========================================================================

  // D1: Hóa đơn >= 5 triệu thanh toán bằng Tiền mặt (NĐ 181/2025/NĐ-CP)
  {
    const offending = [];
    periodEntries.forEach((e) => {
      const cr = String(e.credit_account || '').trim();
      const dr = String(e.debit_account || '').trim();
      const amt = Number(e.amount || 0);
      if (
        cr.startsWith('111') &&
        amt >= nonCashThreshold &&
        !dr.startsWith('112') &&
        !dr.startsWith('111') &&
        !dr.startsWith('113') &&
        !dr.startsWith('334') &&
        !dr.startsWith('141') &&
        !dr.startsWith('1388') &&
        !dr.startsWith('3388')
      ) {
        offending.push({
          docNo: e.voucher_no,
          voucherId: e.voucher_id || null,
          date: e.entry_date,
          party: resolvePartnerName(e.partner_id, e.partner_name),
          amount: amt,
          reason: `Chi tiền mặt ${fmtVnd(amt)} (≥ ${fmtVnd(nonCashThreshold)}) vào TK ${dr} — rủi ro không được khấu trừ VAT & bị loại chi phí TNDN (NĐ 181/2025)!`,
        });
      }
    });
    const status = offending.length > 0 ? 'WARNING' : 'PASS';
    checks.push({
      id: 'D1',
      group: 'D',
      groupLabel: 'Thuế TNDN & Kho xăng dầu',
      title: `D1. Rủi ro chi Tiền mặt ≥ ${fmtVnd(nonCashThreshold)} (Nghị định 181/2025/NĐ-CP)`,
      status,
      statusLabel: buildStatusLabel(status),
      summary:
        status === 'PASS'
          ? 'Không phát hiện khoản chi mua hàng/dịch vụ bằng tiền mặt vượt ngưỡng không dùng tiền mặt.'
          : `Phát hiện ${offending.length} phiếu chi tiền mặt ≥ ${fmtVnd(nonCashThreshold)} cần kiểm tra chứng từ chuyển khoản hoặc loại trừ B4.`,
      offendingDocs: offending.slice(0, 40),
      fixGuide: 'Kiểm tra nếu thực tế đã chuyển khoản thì sửa TK Có sang 1121-*; nếu trả tiền mặt thật thì tích loại trừ VAT & chỉ tiêu B4 TNDN.',
    });
  }

  // D2: Rủi ro Thanh tra Thuế — Tồn quỹ tiền mặt ảo lớn trong khi vẫn hạch toán Chi phí lãi vay (1111 vs 635)
  {
    const totalCashClosing = cashScan.closingByAcc.reduce((s, x) => s + x.closing, 0);
    const totalLoanInterest635 = periodEntries
      .filter((e) => String(e.debit_account || '').startsWith('635'))
      .reduce((s, e) => s + getDebitAmt(e), 0);
    const offending = [];
    if (totalCashClosing >= 1000000000 && totalLoanInterest635 > 0) {
      offending.push({
        docNo: '1111 ↔ 635',
        date: dateTo,
        party: 'Rủi ro Thanh tra Thuế TNDN',
        amount: totalLoanInterest635,
        reason: `Tồn quỹ tiền mặt trên sổ đang là ${fmtVnd(totalCashClosing)} (rất lớn) trong khi công ty vẫn trả lãi vay ${fmtVnd(totalLoanInterest635)} (TK 635) — cơ quan Thuế rất hay xuất toán chi phí lãi vay nếu không giải trình được nhu cầu tiền mặt!`,
      });
    }
    const status = offending.length > 0 ? 'WARNING' : 'PASS';
    checks.push({
      id: 'D2',
      group: 'D',
      groupLabel: 'Thuế TNDN & Kho xăng dầu',
      title: 'D2. Rủi ro Tồn quỹ Tiền mặt lớn vs Chi phí Lãi vay (TK 1111 ↔ 635)',
      status,
      statusLabel: buildStatusLabel(status),
      summary:
        status === 'PASS'
          ? `Tỷ lệ tiền mặt (${fmtVnd(totalCashClosing)}) và lãi vay (${fmtVnd(totalLoanInterest635)}) ở mức hợp lý.`
          : `CẢNH BÁO THUẾ: Tồn quỹ tiền mặt ${fmtVnd(totalCashClosing)} song song lãi vay ${fmtVnd(totalLoanInterest635)} — cần rà soát hồ sơ quỹ & biên bản kiểm kê!`,
      offendingDocs: offending,
      fixGuide: 'Rà soát lại các khoản chi tiền mặt chưa hạch toán, hoàn trả vốn mượn cổ đông (3388) hoặc lập biên bản kiểm kê quỹ + phương án sử dụng vốn lưu động rõ ràng.',
    });
  }

  // D3: Kiểm soát Kho Xăng Dầu âm theo NGÀY & Bán dưới giá vốn (632 > 5111)
  {
    const offending = [];
    // Quét tồn kho từng mặt hàng theo ngày từ purchase_invoices & sales_invoices
    const fuelOpenMap = new Map();
    const invOpen = Array.isArray(openingBalances?.inventory) ? openingBalances.inventory : [];
    invOpen.forEach((it) => {
      const k = normalizeFuelKey(it?.item_code || it?.fuel_code || it?.item_name);
      if (k) fuelOpenMap.set(k, (fuelOpenMap.get(k) || 0) + Number(it?.opening_qty ?? it?.quantity ?? 0));
    });

    const eventsByFuel = new Map();
    const pushEvent = (fuelKey, date, qtyDelta, docNo) => {
      if (!fuelKey || !qtyDelta || !date) return;
      const list = eventsByFuel.get(fuelKey) || [];
      list.push({ date: toDateStr(date), delta: qtyDelta, docNo });
      eventsByFuel.set(fuelKey, list);
    };

    (Array.isArray(purchaseInvoices) ? purchaseInvoices : []).forEach((pi) => {
      if (!pi || ['CANCELLED', 'VOID', 'REVERSED'].includes(String(pi.status || '').toUpperCase())) return;
      if (!matchStation(pi)) return;
      const items = Array.isArray(pi.items) ? pi.items : [];
      items.forEach((it) => {
        const k = normalizeFuelKey(it.item_code || it.fuel_type || it.item_name || it.name);
        if (k && STANDARD_FUELS[k]) pushEvent(k, pi.invoice_date, Number(it.quantity || 0), pi.invoice_no);
      });
    });

    (Array.isArray(salesInvoices) ? salesInvoices : []).forEach((si) => {
      if (!si || ['CANCELLED', 'VOID', 'REVERSED'].includes(String(si.status || '').toUpperCase())) return;
      if (!matchStation(si)) return;
      const items = Array.isArray(si.items) ? si.items : [];
      items.forEach((it) => {
        const k = normalizeFuelKey(it.item_code || it.fuel_type || it.item_name || it.name);
        if (k && STANDARD_FUELS[k]) pushEvent(k, si.invoice_date, -Number(it.quantity || 0), si.invoice_no);
      });
    });

    eventsByFuel.forEach((evs, fuelKey) => {
      let running = fuelOpenMap.get(fuelKey) || 0;
      const byDay = new Map();
      evs.forEach((ev) => {
        if (dateFrom && ev.date < dateFrom) {
          running += ev.delta;
        } else if (!dateTo || ev.date <= dateTo) {
          const cur = byDay.get(ev.date) || { delta: 0, doc: ev.docNo };
          cur.delta += ev.delta;
          if (ev.delta < 0) cur.doc = ev.docNo;
          byDay.set(ev.date, cur);
        }
      });
      let reportedForFuel = 0;
      Array.from(byDay.keys())
        .sort()
        .forEach((d) => {
          running += byDay.get(d).delta;
          if (running < -50 && reportedForFuel < 5) {
            reportedForFuel += 1;
            offending.push({
              docNo: `${fuelKey} (${d})`,
              date: d,
              party: STANDARD_FUELS[fuelKey]?.fuel_name || fuelKey,
              amount: Math.round(Math.abs(running)),
              reason: `Âm kho ${Math.abs(running).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} Lít vào ngày ${d} (nghi xuất trùng hóa đơn hoặc thiếu hóa đơn nhập kho trước ngày này)`,
            });
          }
        });
    });

    const rev511 = periodEntries
      .filter((e) => String(e.credit_account || '').startsWith('511'))
      .reduce((s, e) => s + getCreditAmt(e), 0);
    const cogs632 = periodEntries
      .filter((e) => String(e.debit_account || '').startsWith('632'))
      .reduce((s, e) => s + getDebitAmt(e), 0);
    if (cogs632 > 0 && rev511 > 0 && cogs632 > rev511) {
      offending.push({
        docNo: '632 > 5111',
        date: dateTo,
        party: 'Tỷ suất lãi gộp âm',
        amount: cogs632 - rev511,
        reason: `Giá vốn hàng bán (${fmtVnd(cogs632)}) lớn hơn Doanh thu (${fmtVnd(rev511)}) — bán dưới giá vốn cần giải trình với Cơ quan Thuế!`,
      });
    }

    const status = offending.some((o) => o.reason.includes('Âm kho')) ? 'ERROR' : offending.length > 0 ? 'WARNING' : 'PASS';
    checks.push({
      id: 'D3',
      group: 'D',
      groupLabel: 'Thuế TNDN & Kho xăng dầu',
      title: 'D3. Kiểm soát Xuất Âm Kho Xăng Dầu theo ngày & Bán dưới Giá vốn',
      status,
      statusLabel: buildStatusLabel(status),
      summary:
        status === 'PASS'
          ? 'Không phát hiện ngày xuất âm kho (> 50L) và không có tình trạng giá vốn vượt doanh thu.'
          : `Phát hiện ${offending.length} cảnh báo âm kho theo ngày hoặc giá vốn > doanh thu.`,
      offendingDocs: offending,
      fixGuide: 'Kiểm tra lại các hóa đơn nhập kho Petrolimex/Hoàng Gia cùng ngày hoặc rà soát hóa đơn bán ra bị xuất trùng log EGAS.',
    });
  }

  // D4: Kiểm tra đủ bút toán định kỳ cuối tháng (Giá vốn 632, Khấu hao 214/242, Lương 334)
  {
    const monthsInPeriod = new Set();
    periodEntries.forEach((e) => {
      const m = toDateStr(e.entry_date).slice(0, 7);
      if (m.length === 7) monthsInPeriod.add(m);
    });
    const offending = [];
    Array.from(monthsInPeriod)
      .sort()
      .forEach((m) => {
        const mEntries = periodEntries.filter((e) => toDateStr(e.entry_date).startsWith(m));
        const hasRev = mEntries.some((e) => String(e.credit_account || '').startsWith('511'));
        const hasCogs = mEntries.some((e) => String(e.debit_account || '').startsWith('632'));
        const hasDepr = mEntries.some(
          (e) => String(e.credit_account || '').startsWith('214') || String(e.credit_account || '').startsWith('242')
        );
        const hasPayroll = mEntries.some((e) => String(e.credit_account || '').startsWith('334') || String(e.debit_account || '').startsWith('334'));
        if (hasRev && !hasCogs) {
          offending.push({
            docNo: `THANG-${m}`,
            date: `${m}-28`,
            party: `Kỳ ${m}`,
            amount: 0,
            reason: `Tháng ${m} đã có Doanh thu (5111) nhưng CHƯA chạy bút toán Giá vốn BQGQ (632/1561)!`,
          });
        }
        if (hasRev && !hasDepr) {
          offending.push({
            docNo: `KH-${m}`,
            date: `${m}-28`,
            party: `Kỳ ${m}`,
            amount: 0,
            reason: `Tháng ${m} chưa có bút toán Khấu hao TSCĐ (214) / Phân bổ CCDC (242)`,
          });
        }
        if (hasRev && !hasPayroll) {
          offending.push({
            docNo: `LUONG-${m}`,
            date: `${m}-28`,
            party: `Kỳ ${m}`,
            amount: 0,
            reason: `Tháng ${m} chưa có bút toán hạch toán hoặc chi trả Lương (334)`,
          });
        }
      });
    const hasMissingCogs = offending.some((o) => o.reason.includes('632/1561'));
    const status = hasMissingCogs ? 'ERROR' : offending.length > 0 ? 'WARNING' : 'PASS';
    checks.push({
      id: 'D4',
      group: 'D',
      groupLabel: 'Thuế TNDN & Kho xăng dầu',
      title: 'D4. Kiểm tra đủ bút toán cuối tháng (Giá vốn 632 • Khấu hao 214/242 • Lương 334)',
      status,
      statusLabel: buildStatusLabel(status),
      summary:
        status === 'PASS'
          ? `Tất cả ${monthsInPeriod.size} tháng phát sinh đều đã đủ Giá vốn, Khấu hao và Lương.`
          : `Phát hiện ${offending.length} mục chốt cuối tháng còn thiếu trước khi lên BCTC.`,
      offendingDocs: offending.slice(0, 48),
      fixGuide: 'Vào Kho hàng → bấm "Chạy Giá vốn BQGQ (632/1561)" và vào Kế toán Tổng hợp → Chốt kỳ để chạy Khấu hao / Lương từng tháng.',
    });
  }

  const passedCount = checks.filter((c) => c.status === 'PASS').length;
  const warningCount = checks.filter((c) => c.status === 'WARNING' || c.status === 'INFO').length;
  const errorCount = checks.filter((c) => c.status === 'ERROR').length;

  return {
    dateFrom,
    dateTo,
    stationFilter,
    totalCount: checks.length,
    passedCount,
    warningCount,
    errorCount,
    scannedEntryCount: periodEntries.length,
    checks,
    generatedAt: new Date().toISOString(),
  };
}
