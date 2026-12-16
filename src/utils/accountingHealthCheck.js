/**
 * HÀ SƠN PETRO - BỘ KIỂM TRA ĐỐI CHIẾU SỔ SÁCH TỰ ĐỘNG TRƯỚC KHI KHÓA KỲ (8 CHỐT CHẶN)
 * Tuân thủ Thông tư 99/2025/TT-BTC & Luật Kế toán 88/2015/QH13
 */

function getOpeningAccNet(openingBalances, accCode) {
  if (!openingBalances) return 0;
  if (Array.isArray(openingBalances.accounts)) {
    return openingBalances.accounts
      .filter((a) => a && (a.account_code === accCode || a.accountCode === accCode))
      .reduce(
        (s, a) =>
          s +
          Number(a.opening_debit ?? a.debitOpening ?? 0) -
          Number(a.opening_credit ?? a.creditOpening ?? 0),
        0
      );
  }
  if (Array.isArray(openingBalances)) {
    return openingBalances
      .filter((a) => a && (a.account_code === accCode || a.accountCode === accCode))
      .reduce(
        (s, a) =>
          s +
          Number(a.opening_debit ?? a.debitOpening ?? 0) -
          Number(a.opening_credit ?? a.creditOpening ?? 0),
        0
      );
  }
  return Number(openingBalances?.[accCode]?.debit || 0) - Number(openingBalances?.[accCode]?.credit || 0);
}

function hasExplicitSplitAmounts(e) {
  return e && (e.debit_amount !== undefined || e.credit_amount !== undefined);
}

function getLineDebitAmount(e) {
  if (!e) return 0;
  if (hasExplicitSplitAmounts(e)) {
    return Number(e.debit_amount || 0);
  }
  return e.debit_account && String(e.debit_account).trim() !== '' ? Number(e.amount || 0) : 0;
}

function getLineCreditAmount(e) {
  if (!e) return 0;
  if (hasExplicitSplitAmounts(e)) {
    return Number(e.credit_amount || 0);
  }
  return e.credit_account && String(e.credit_account).trim() !== '' ? Number(e.amount || 0) : 0;
}

function getStatusLabel(status) {
  if (status === 'ERROR') return 'LỖI ĐỎ';
  if (status === 'WARNING') return 'CẢNH BÁO';
  if (status === 'UNVERIFIED') return 'CHƯA KIỂM';
  return 'ĐẠT';
}

function isNon632InventoryOut(e) {
  if (!e) return false;
  if (e.is_internal || e.is_loss_within_norm) return true;
  const dr = String(e.debit_account || '').trim();
  if (!dr) return false;
  return (
    dr === '331' ||
    dr === '1381' ||
    dr === '1388' ||
    dr === '156' ||
    dr === '1561' ||
    dr.startsWith('641') ||
    dr.startsWith('642') ||
    dr.startsWith('811')
  );
}

export function runAccountingHealthCheck(monthKey = '2026-11', snapshot = {}) {
  const {
    allJournalEntries = [],
    salesInvoices = [],
    purchaseInvoices = [],
    shiftLogs = [],
    voucherVault = [],
    advanceSettlements = [],
    requests = [],
    nonCashPaymentThreshold = 5000000,
    openingBalances = {},
  } = snapshot;

  const s10Source =
    snapshot.s10InventorySummary !== undefined
      ? snapshot.s10InventorySummary
      : snapshot.s10Details !== undefined
      ? snapshot.s10Details
      : snapshot.s10Items !== undefined
      ? snapshot.s10Items
      : snapshot.inventoryDetails;

  const tanksList = Array.isArray(snapshot.tanks)
    ? snapshot.tanks
    : Array.isArray(snapshot.systemConfig?.tanks)
    ? snapshot.systemConfig.tanks
    : [];

  const results = [];
  const entriesInMonth = (Array.isArray(allJournalEntries) ? allJournalEntries : []).filter((e) => {
    if (!e || e.is_cancelled) return false;
    const st = String(e.doc_status || e.status || '').trim().toUpperCase();
    if (st === 'CANCELLED' || st === 'VOID') return false;
    return (e.entry_date || '').startsWith(monthKey);
  });

  // =========================================================================
  // CHỐT CHẶN 1: CÂN ĐỐI CĐPS & ÂM QUỸ TIỀN MẶT (1111-VP, 1111-CHxx)
  // Tách riêng debit_amount & credit_amount; kiểm tra Σ Nợ === Σ Có từng voucher_no
  // =========================================================================
  {
    const offendingDocs = [];
    const details = [];

    if (entriesInMonth.length === 0) {
      results.push({
        id: 1,
        title: '1. Cân đối CĐPS & Âm Quỹ Tiền Mặt (TK 111)',
        status: 'UNVERIFIED',
        statusLabel: getStatusLabel('UNVERIFIED'),
        summary: `Chưa có bút toán phát sinh trong kỳ ${monthKey} để đối chiếu CĐPS & quỹ tiền mặt.`,
        details: ['Không có dữ liệu Nhật ký chung trong kỳ được chọn.'],
        offendingDocs: [],
        fixGuide: 'Kiểm tra lại kỳ kế toán hoặc phát sinh bút toán trong Sổ Nhật ký chung.',
        targetTab: 'JOURNALS',
        targetRoute: '/accounting',
      });
    } else {
      let totalDr = 0;
      let totalCr = 0;
      const voucherTotals = new Map();

      entriesInMonth.forEach((e) => {
        const drAmt = getLineDebitAmount(e);
        const crAmt = getLineCreditAmount(e);
        totalDr += drAmt;
        totalCr += crAmt;

        const vKey = String(e.voucher_no || e.id || 'NO_VOUCHER');
        const cur = voucherTotals.get(vKey) || {
          voucherNo: vKey,
          date: e.entry_date || monthKey,
          party: e.partner_name || e.source_module || 'Nhật ký chung',
          dr: 0,
          cr: 0,
        };
        cur.dr += drAmt;
        cur.cr += crAmt;
        voucherTotals.set(vKey, cur);
      });

      const imbalancedVouchers = [];
      voucherTotals.forEach((v) => {
        const vDiff = Math.abs(v.dr - v.cr);
        if (vDiff > 1) {
          imbalancedVouchers.push(v.voucherNo);
          details.push(
            `Chứng từ ${v.voucherNo} mất cân đối Nợ/Có: Nợ ${v.dr.toLocaleString('vi-VN')} ₫ ≠ Có ${v.cr.toLocaleString('vi-VN')} ₫ (lệch ${vDiff.toLocaleString('vi-VN')} ₫).`
          );
          offendingDocs.push({
            docNo: v.voucherNo,
            date: v.date,
            party: v.party,
            amount: vDiff,
            reason: `Tổng Nợ (${v.dr.toLocaleString('vi-VN')} ₫) ≠ Tổng Có (${v.cr.toLocaleString('vi-VN')} ₫)`,
          });
        }
      });

      const drCrDiff = Math.abs(totalDr - totalCr);
      if (drCrDiff > 1) {
        details.push(
          `Lệch CĐPS toàn kỳ: Tổng Nợ (${totalDr.toLocaleString('vi-VN')} ₫) khác Tổng Có (${totalCr.toLocaleString('vi-VN')} ₫), chênh lệch: ${drCrDiff.toLocaleString('vi-VN')} ₫`
        );
      }

      // Tự động gom toàn bộ tài khoản két tiền mặt 1111 từ danh sách trạm thực tế + sổ cái (CH22, CH18, VP...)
      const cashAccountSet = new Set(['1111', '1111-VP']);
      const cfgStations = Array.isArray(snapshot.stations)
        ? snapshot.stations
        : Array.isArray(snapshot.systemConfig?.stations)
        ? snapshot.systemConfig.stations
        : [];
      cfgStations.forEach((st) => {
        const rawCode = String(st?.station_code || st?.code || '').trim().toUpperCase();
        if (!rawCode) return;
        const suffix = rawCode.replace(/^HSP-/, '');
        if (suffix) cashAccountSet.add(`1111-${suffix}`);
      });
      entriesInMonth.forEach((e) => {
        const dr = String(e.debit_account || '').trim();
        const cr = String(e.credit_account || '').trim();
        if (dr.startsWith('1111')) cashAccountSet.add(dr);
        if (cr.startsWith('1111')) cashAccountSet.add(cr);
      });
      const cashAccounts = Array.from(cashAccountSet);
      const negativeCashDays = [];

      cashAccounts.forEach((acc) => {
        let cumBalance = getOpeningAccNet(openingBalances, acc);
        const accEntries = entriesInMonth.filter((e) => e.debit_account === acc || e.credit_account === acc);
        const dateMap = {};
        accEntries.forEach((e) => {
          const d = e.entry_date || `${monthKey}-01`;
          if (!dateMap[d]) dateMap[d] = { dr: 0, cr: 0, vouchers: [] };
          if (e.debit_account === acc) {
            dateMap[d].dr += hasExplicitSplitAmounts(e) ? Number(e.debit_amount || 0) : Number(e.amount || 0);
          }
          if (e.credit_account === acc) {
            dateMap[d].cr += hasExplicitSplitAmounts(e) ? Number(e.credit_amount || 0) : Number(e.amount || 0);
            dateMap[d].vouchers.push(e);
          }
        });
        Object.keys(dateMap)
          .sort()
          .forEach((d) => {
            cumBalance += dateMap[d].dr - dateMap[d].cr;
            if (cumBalance < 0) {
              negativeCashDays.push(`Quỹ ${acc} âm ${Math.abs(cumBalance).toLocaleString('vi-VN')} ₫ vào ngày ${d}`);
              dateMap[d].vouchers.forEach((v) => {
                offendingDocs.push({
                  docNo: v.voucher_no || v.id,
                  date: d,
                  party: v.partner_name || acc,
                  amount: Number(v.credit_amount ?? v.amount ?? 0),
                  reason: `Chi tiền mặt vượt tồn quỹ ${acc} (Âm ${Math.abs(cumBalance).toLocaleString('vi-VN')} ₫). ${v.description || ''}`,
                });
              });
            }
          });
      });

      let status = 'PASS';
      if (drCrDiff > 1 || imbalancedVouchers.length > 0 || negativeCashDays.length > 0) {
        status = 'ERROR';
      }
      if (negativeCashDays.length > 0) {
        details.push(...negativeCashDays);
      }

      results.push({
        id: 1,
        title: '1. Cân đối CĐPS & Âm Quỹ Tiền Mặt (TK 111)',
        status,
        statusLabel: getStatusLabel(status),
        imbalancedVouchers,
        summary:
          status === 'PASS'
            ? `Cân đối Nợ = Có (${totalDr.toLocaleString('vi-VN')} ₫) trên ${voucherTotals.size} chứng từ, không âm quỹ tiền mặt.`
            : `${details.length} lỗi cân đối Nợ/Có hoặc âm quỹ tiền mặt.`,
        details,
        offendingDocs,
        fixGuide:
          'Kiểm tra các chứng từ lệch Nợ/Có, Số dư đầu kỳ TK 1111 (VP, CH01, CH02) hoặc đối soát lại thứ tự thu trước chi sau.',
        targetTab: 'JOURNALS',
        targetRoute: '/accounting',
      });
    }
  }

  // =========================================================================
  // CHỐT CHẶN 2: KHỚP DOANH THU SỔ CÁI (5111) ↔ M-INVOICE
  // =========================================================================
  {
    const rev5111Cr = entriesInMonth
      .filter((e) => e.credit_account === '5111' || e.credit_account === '511')
      .reduce((s, e) => s + getLineCreditAmount(e), 0);
    const rev5111Dr = entriesInMonth
      .filter((e) => e.debit_account === '5111' || e.debit_account === '511' || e.debit_account === '5211')
      .reduce((s, e) => s + getLineDebitAmount(e), 0);
    const netGlRevenue = Math.max(0, rev5111Cr - rev5111Dr);

    const validMonthInvoices = (Array.isArray(salesInvoices) ? salesInvoices : []).filter(
      (inv) => (inv.invoice_date || '').startsWith(monthKey) && inv.status !== 'CANCELLED' && inv.status !== 'VOID'
    );
    const mInvoiceRevenue = validMonthInvoices.reduce(
      (s, inv) => s + Number(inv.pre_tax_amount || inv.amount_before_vat || inv.total_pretax || 0),
      0
    );

    const diff = Math.abs(netGlRevenue - mInvoiceRevenue);
    let status = 'PASS';
    const details = [];
    const offendingDocs = [];

    if (netGlRevenue === 0 && mInvoiceRevenue === 0) {
      status = 'UNVERIFIED';
      details.push(`Chưa có phát sinh doanh thu TK 5111 và chưa có hóa đơn bán ra M-Invoice trong kỳ ${monthKey}.`);
    } else if (netGlRevenue > 0 && mInvoiceRevenue === 0) {
      status = 'ERROR';
      details.push(`Sổ Cái TK 5111 thuần ghi nhận ${netGlRevenue.toLocaleString('vi-VN')} ₫ nhưng Bảng kê HĐĐT bán ra (M-Invoice) đang trống (0 ₫).`);
      entriesInMonth
        .filter((e) => e.credit_account === '5111' || e.credit_account === '511')
        .forEach((e) => {
          offendingDocs.push({
            docNo: e.voucher_no || e.id,
            date: e.entry_date,
            party: e.partner_name || 'Bán lẻ / 5111',
            amount: getLineCreditAmount(e),
            reason: 'Đã ghi nhận doanh thu 5111 nhưng chưa đối chiếu được hóa đơn M-Invoice bán ra tương ứng.',
          });
        });
    } else if (diff > 1000 || (mInvoiceRevenue > 0 && netGlRevenue === 0)) {
      status = 'ERROR';
      details.push(`Sổ Cái TK 5111 thuần: ${netGlRevenue.toLocaleString('vi-VN')} ₫`);
      details.push(`Doanh thu trước thuế M-Invoice: ${mInvoiceRevenue.toLocaleString('vi-VN')} ₫`);
      details.push(`Chênh lệch chưa khớp: ${diff.toLocaleString('vi-VN')} ₫ (vượt trần 1.000 ₫)`);
      validMonthInvoices.forEach((inv) => {
        offendingDocs.push({
          docNo: inv.invoice_no || inv.invoice_number || inv.id,
          date: inv.invoice_date,
          party: inv.buyer_name || inv.customer_name || 'Khách hàng',
          amount: Number(inv.pre_tax_amount || inv.amount_before_vat || inv.total_pretax || 0),
          reason: `Hóa đơn M-Invoice kỳ ${monthKey} (TK 5111 lệch ${diff.toLocaleString('vi-VN')} ₫ so với Bảng kê bán ra)`,
        });
      });
    }

    results.push({
      id: 2,
      title: '2. Khớp Doanh Thu Sổ Cái (5111) ↔ M-Invoice',
      status,
      statusLabel: getStatusLabel(status),
      summary:
        status === 'PASS'
          ? `Khớp 100% doanh thu M-Invoice (${(netGlRevenue || mInvoiceRevenue).toLocaleString('vi-VN')} ₫).`
          : status === 'UNVERIFIED'
          ? `Chưa có dữ liệu doanh thu 5111 & M-Invoice trong kỳ ${monthKey}.`
          : `Lệch ${diff.toLocaleString('vi-VN')} ₫ giữa Sổ Cái 5111 và HĐĐT M-Invoice.`,
      details,
      offendingDocs,
      fixGuide:
        'Kiểm tra các Ca M16 trong kỳ hoặc đối chiếu lại hóa đơn bán ra trong mục Sổ sách & HĐĐT → Kho HĐĐT (Cổng thuế) để tránh trùng/thiếu bút toán 5111.',
      targetTab: 'GDT_HUB',
      targetRoute: '/ledgers-tax',
    });
  }

  // =========================================================================
  // CHỐT CHẶN 3: KHỚP TỒN KHO SỔ CÁI (1561) ↔ SỔ CHI TIẾT VTHH (S10-DN)
  // =========================================================================
  {
    const open1561 = getOpeningAccNet(openingBalances, '1561');
    const dr1561 = entriesInMonth
      .filter((e) => e.debit_account === '1561' || e.debit_account === '156')
      .reduce((s, e) => s + getLineDebitAmount(e), 0);
    const cr1561 = entriesInMonth
      .filter((e) => e.credit_account === '1561' || e.credit_account === '156')
      .reduce((s, e) => s + getLineCreditAmount(e), 0);
    const endGl1561 = open1561 + dr1561 - cr1561;

    const details = [];
    const offendingDocs = [];
    let hasError = false;

    if (endGl1561 < 0) {
      hasError = true;
      details.push(`TK 1561 bị âm số dư cuối kỳ: ${endGl1561.toLocaleString('vi-VN')} ₫ (sai nguyên lý kế toán kho hàng)`);
      offendingDocs.push({
        docNo: 'TK 1561',
        date: `${monthKey}-01`,
        party: 'Kho Xăng Dầu',
        amount: endGl1561,
        reason: `Số dư đầu kỳ (${open1561.toLocaleString('vi-VN')} ₫) + Nhập (${dr1561.toLocaleString('vi-VN')} ₫) - Xuất (${cr1561.toLocaleString('vi-VN')} ₫) < 0`,
      });
    }

    // Kiểm tra âm bồn chứa thực tế nếu snapshot có truyền danh sách tanks
    tanksList.forEach((tank) => {
      const vol = Number(tank?.current_volume ?? tank?.closing_volume ?? 0);
      if (vol < 0) {
        hasError = true;
        const tankLabel = tank.tank_code || tank.name || tank.id || 'Bồn chứa';
        details.push(`Bồn ${tankLabel} (${tank.station_code || 'Trạm'}) đang bị âm tồn: ${vol.toLocaleString('vi-VN')} lít.`);
        offendingDocs.push({
          docNo: String(tankLabel),
          date: `${monthKey}-01`,
          party: tank.station_code || 'Kho Trạm',
          amount: vol,
          reason: `Tồn bồn thực tế âm (${vol.toLocaleString('vi-VN')} L)`,
        });
      }
    });

    let hasS10Data = false;
    let s10TotalValue = 0;

    if (typeof s10Source === 'number' && !Number.isNaN(s10Source)) {
      hasS10Data = true;
      s10TotalValue = Number(s10Source);
    } else if (Array.isArray(s10Source) && s10Source.length > 0) {
      hasS10Data = true;
      s10Source.forEach((item) => {
        const qty = Number(item.closing_qty ?? item.ending_qty ?? item.qty ?? item.volume ?? 0);
        const val = Number(item.closing_value ?? item.ending_value ?? item.total_value ?? item.value ?? item.amount ?? 0);
        s10TotalValue += val;
        if (qty < 0 || val < 0) {
          hasError = true;
          const itemName = item.item_name || item.fuel_type || item.item_code || 'VTHH';
          details.push(`S10-DN mặt hàng ${itemName} bị âm tồn kho (SL: ${qty.toLocaleString('vi-VN')}, Giá trị: ${val.toLocaleString('vi-VN')} ₫).`);
          offendingDocs.push({
            docNo: item.item_code || itemName,
            date: `${monthKey}-01`,
            party: item.station_code || item.tank_code || 'S10-DN',
            amount: val < 0 ? val : qty,
            reason: `Âm tồn chi tiết S10-DN: SL=${qty}, Giá trị=${val.toLocaleString('vi-VN')} ₫`,
          });
        }
      });
    } else if (s10Source && typeof s10Source === 'object' && !Array.isArray(s10Source)) {
      const itemsArr = Array.isArray(s10Source.items)
        ? s10Source.items
        : Array.isArray(s10Source.rows)
        ? s10Source.rows
        : null;
      const explicitTotal = s10Source.totalValue ?? s10Source.total_value ?? s10Source.closingValue;
      if (explicitTotal !== undefined && explicitTotal !== null) {
        hasS10Data = true;
        s10TotalValue = Number(explicitTotal);
      } else if (itemsArr && itemsArr.length > 0) {
        hasS10Data = true;
      }
      if (itemsArr) {
        let sumArrVal = 0;
        itemsArr.forEach((item) => {
          const qty = Number(item.closing_qty ?? item.ending_qty ?? item.qty ?? 0);
          const val = Number(item.closing_value ?? item.ending_value ?? item.total_value ?? item.value ?? 0);
          sumArrVal += val;
          if (qty < 0 || val < 0) {
            hasError = true;
            const itemName = item.item_name || item.fuel_type || item.item_code || 'VTHH';
            details.push(`S10-DN mặt hàng ${itemName} bị âm tồn kho (SL: ${qty}, GT: ${val.toLocaleString('vi-VN')} ₫).`);
            offendingDocs.push({
              docNo: item.item_code || itemName,
              date: `${monthKey}-01`,
              party: item.station_code || item.tank_code || 'S10-DN',
              amount: val < 0 ? val : qty,
              reason: `Âm tồn chi tiết S10-DN`,
            });
          }
        });
        if (explicitTotal === undefined || explicitTotal === null) {
          s10TotalValue = sumArrVal;
        }
      }
    }

    let status = 'PASS';
    if (hasError) {
      status = 'ERROR';
    } else if (!hasS10Data) {
      status = 'UNVERIFIED';
      details.push('Chưa có bảng tổng hợp chi tiết kho S10-DN trong dữ liệu đối chiếu — không thể xác nhận khớp 1561.');
    } else {
      const s10Diff = Math.abs(endGl1561 - s10TotalValue);
      if (s10Diff > 1000) {
        status = 'ERROR';
        details.push(
          `Lệch tồn kho Sổ Cái TK 1561 (${endGl1561.toLocaleString('vi-VN')} ₫) ↔ Tổng tồn S10-DN (${s10TotalValue.toLocaleString('vi-VN')} ₫): Chênh lệch ${s10Diff.toLocaleString('vi-VN')} ₫.`
        );
        offendingDocs.push({
          docNo: '1561 vs S10-DN',
          date: `${monthKey}-28`,
          party: 'Kho Xăng Dầu',
          amount: s10Diff,
          reason: `Sổ cái 1561 = ${endGl1561.toLocaleString('vi-VN')} ₫ ≠ S10-DN = ${s10TotalValue.toLocaleString('vi-VN')} ₫`,
        });
      }
    }

    results.push({
      id: 3,
      title: '3. Khớp Tồn Kho Sổ Cái (1561) ↔ Sổ Chi Tiết VTHH (S10-DN)',
      status,
      statusLabel: getStatusLabel(status),
      summary:
        status === 'PASS'
          ? `Tồn kho TK 1561 (${endGl1561.toLocaleString('vi-VN')} ₫) khớp S10-DN (${s10TotalValue.toLocaleString('vi-VN')} ₫).`
          : status === 'UNVERIFIED'
          ? `Chưa có dữ liệu S10-DN để đối chiếu với TK 1561 (${endGl1561.toLocaleString('vi-VN')} ₫).`
          : `Tồn kho TK 1561 bị âm hoặc lệch so với S10-DN!`,
      details,
      offendingDocs,
      fixGuide: 'Kiểm tra lại Số dư đầu kỳ TK 1561, Sổ chi tiết NXT S10-DN, hóa đơn XML nhập kho và bút toán Giá vốn BQGQ cuối kỳ.',
      targetTab: 'LEDGERS',
      targetRoute: '/ledgers-tax',
    });
  }

  // =========================================================================
  // CHỐT CHẶN 4: TIỀN NỘP TRẠM CHƯA XÁC NHẬN & CÔNG NỢ POS (131-POS)
  // =========================================================================
  {
    const details = [];
    let hasError = false;
    let hasWarn = false;

    const today = new Date();
    (Array.isArray(shiftLogs) ? shiftLogs : []).forEach((sh) => {
      if (sh.bank_deposit_amount > 0 && sh.bank_deposit_status === 'PENDING_CONFIRM') {
        const shDate = new Date(sh.date || sh.shift_date || today);
        const diffDays = Math.floor((today - shDate) / (1000 * 60 * 60 * 24));
        if (diffDays > 3) {
          hasWarn = true;
          details.push(
            `Ca ${sh.shift_code || sh.id} (${sh.station_code || 'Trạm'}): Nộp ${Number(sh.bank_deposit_amount).toLocaleString('vi-VN')} ₫ quá ${diffDays} ngày chưa được Kế toán bấm xác nhận nhận tiền!`
          );
        }
      }
    });

    const drPos = entriesInMonth.filter((e) => e.debit_account === '131-POS').reduce((s, e) => s + getLineDebitAmount(e), 0);
    const crPos = entriesInMonth.filter((e) => e.credit_account === '131-POS').reduce((s, e) => s + getLineCreditAmount(e), 0);
    const endPos = drPos - crPos;
    const offendingDocs = [];
    if (endPos < 0) {
      hasError = true;
      details.push(`Tài khoản 131-POS bị âm số dư (${endPos.toLocaleString('vi-VN')} ₫). Cần rà soát lại đối chiếu quẹt thẻ.`);
      entriesInMonth
        .filter((e) => e.credit_account === '131-POS')
        .forEach((e) => {
          offendingDocs.push({
            docNo: e.voucher_no || e.id,
            date: e.entry_date,
            party: e.partner_name || 'Máy POS',
            amount: getLineCreditAmount(e),
            reason: `Báo có POS (Có 131-POS) nhưng chưa ghi nhận doanh thu quẹt thẻ POS (Nợ 131-POS) tương ứng từ Ca M16.`,
          });
        });
    }

    const status = hasError ? 'ERROR' : hasWarn ? 'WARNING' : 'PASS';
    results.push({
      id: 4,
      title: '4. Tiền Nộp Trạm Chờ Xác Nhận & Công Nợ Quẹt Thẻ (131-POS)',
      status,
      statusLabel: getStatusLabel(status),
      summary:
        status === 'PASS'
          ? 'Không có lệnh nộp tiền trạm treo quá hạn, công nợ 131-POS cân đối.'
          : `${details.length} vấn đề cần xử lý nộp tiền trạm / POS.`,
      details,
      offendingDocs,
      fixGuide:
        'Kiểm tra kênh thanh toán Quẹt thẻ POS (TK 131-POS) trên các Ca chốt M16 hoặc vào Tài chính → Tiền gửi & Vay → Sao kê & Đối chiếu NH để xác nhận tiền nộp trạm.',
      targetTab: 'bank_reconcile',
      targetRoute: '/treasury',
    });
  }

  // =========================================================================
  // CHỐT CHẶN 5: RỦI RO THUẾ ĐẦU VÀO NGƯỠNG 5.000.000 Đ TIỀN MẶT
  // =========================================================================
  {
    const cashOverInvoices = (Array.isArray(purchaseInvoices) ? purchaseInvoices : []).filter((inv) => {
      const inMonth = (inv.invoice_date || '').startsWith(monthKey);
      const isOver = Number(inv.total_amount || 0) >= Number(nonCashPaymentThreshold || 5000000);
      const isCash =
        inv.payment_status === 'PAID_CASH_VP' ||
        inv.payment_status === 'PAID_CASH_STATION' ||
        inv.payment_account === '1111' ||
        inv.payment_status === 'PAID_CASH';
      const isDeductible = inv.vat_deductible === true;
      return inMonth && isOver && isCash && isDeductible;
    });

    const status = cashOverInvoices.length > 0 ? 'ERROR' : 'PASS';
    const details = cashOverInvoices.map(
      (inv) =>
        `HĐ ${inv.invoice_no || inv.id} (${inv.seller_name}): ${Number(inv.total_amount).toLocaleString('vi-VN')} ₫ thanh toán tiền mặt nhưng đang để Khấu trừ thuế GTGT!`
    );
    const offendingDocs = cashOverInvoices.map((inv) => ({
      docNo: `${inv.serial || ''}/${inv.invoice_no || inv.id}`,
      date: inv.invoice_date,
      party: inv.seller_name,
      amount: Number(inv.total_amount || 0),
      reason: `Hóa đơn >= ${Number(nonCashPaymentThreshold || 5000000).toLocaleString('vi-VN')} ₫ thanh toán tiền mặt nhưng đang chọn Khấu trừ VAT`,
    }));

    results.push({
      id: 5,
      title: '5. Rủi Ro Thuế Đầu Vào Ngưỡng 5.000.000 đ (Điều kiện KTT)',
      status,
      statusLabel: getStatusLabel(status),
      summary:
        status === 'PASS'
          ? '100% hóa đơn >= 5.000.000 đ tuân thủ điều kiện thanh toán không dùng tiền mặt.'
          : `Phát hiện ${cashOverInvoices.length} hóa đơn >= 5.000.000 đ tiền mặt có nguy cơ bị loại trừ thuế!`,
      details,
      offendingDocs,
      fixGuide:
        'Mở tab Sổ sách & HĐĐT → Kho HĐĐT (Cổng thuế) → HĐ Mua vào, kiểm tra phương thức thanh toán chuyển khoản (1121) hoặc phân nhóm thuế GTGT không khấu trừ.',
      targetTab: 'GDT_HUB',
      targetRoute: '/ledgers-tax',
    });
  }

  // =========================================================================
  // CHỐT CHẶN 6: TẠM ỨNG TK 141 QUÁ HẠN HOÀN ỨNG (> 15 NGÀY)
  // =========================================================================
  {
    const details = [];
    const today = new Date();
    const advanceReqs = (Array.isArray(requests) ? requests : []).filter((req) => req && req.request_type === 'ADVANCE');
    const settlementsArr = Array.isArray(advanceSettlements) ? advanceSettlements : [];

    let status = 'PASS';
    if (advanceReqs.length === 0 && settlementsArr.length === 0) {
      status = 'UNVERIFIED';
      details.push('Chưa có dữ liệu đề nghị tạm ứng (ADVANCE) hoặc quyết toán hoàn ứng 141 để kiểm tra.');
    } else {
      advanceReqs.forEach((req) => {
        if (req.status === 'PAID') {
          const reqDate = new Date(req.created_at || today);
          const diffDays = Math.floor((today - reqDate) / (1000 * 60 * 60 * 24));
          const isSettled = settlementsArr.some(
            (s) => s.advance_request_code === req.request_code || s.advance_request_id === req.id
          );
          if (!isSettled && diffDays > 15) {
            details.push(
              `Phiếu tạm ứng ${req.request_code || req.id} (${req.requester_name || 'NV'} - ${Number(req.amount).toLocaleString('vi-VN')} ₫) đã chi quá ${diffDays} ngày chưa lập hoàn ứng!`
            );
          }
        }
      });
      status = details.length > 0 ? 'WARNING' : 'PASS';
    }

    results.push({
      id: 6,
      title: '6. Tạm Ứng TK 141 Quá Hạn Hoàn Ứng (> 15 Ngày)',
      status,
      statusLabel: getStatusLabel(status),
      summary:
        status === 'PASS'
          ? 'Không có khoản tạm ứng nào quá hạn 15 ngày chưa hoàn ứng.'
          : status === 'UNVERIFIED'
          ? 'Chưa có dữ liệu tạm ứng / hoàn ứng TK 141 trong hệ thống.'
          : `Có ${details.length} phiếu tạm ứng quá 15 ngày chưa làm thủ tục thanh quyết toán.`,
      details,
      targetTab: 'ADVANCES',
      targetRoute: '/accounting',
    });
  }

  // =========================================================================
  // CHỐT CHẶN 7: TÍNH LIÊN TỤC CỦA SỐ HIỆU CHỨNG TỪ (VOUCHER VAULT)
  // =========================================================================
  {
    const details = [];
    const monthVouchers = (Array.isArray(voucherVault) ? voucherVault : []).filter((v) =>
      (v.issue_date || v.voucher_date || '').startsWith(monthKey)
    );
    const offendingDocs = [];

    let status = 'PASS';
    if (monthVouchers.length === 0) {
      status = 'UNVERIFIED';
      details.push(`Kho chứng từ (voucherVault) chưa có bản ghi nào trong kỳ ${monthKey} — chưa thể xác nhận tính liên tục số hiệu.`);
    } else {
      const seenNos = new Set();
      const duplicateNos = new Set();
      monthVouchers.forEach((v) => {
        const vNo = v.voucher_no || v.code;
        if (!vNo) return;
        if (seenNos.has(vNo)) {
          duplicateNos.add(vNo);
        } else {
          seenNos.add(vNo);
        }
      });

      if (duplicateNos.size > 0) {
        details.push(`Trùng số hiệu chứng từ: ${Array.from(duplicateNos).join(', ')}`);
        monthVouchers
          .filter((v) => duplicateNos.has(v.voucher_no || v.code))
          .forEach((v) => {
            offendingDocs.push({
              docNo: v.voucher_no || v.code,
              date: v.issue_date || v.voucher_date,
              party: v.person_name || v.partner_name || 'Kho chứng từ',
              amount: Number(v.amount || 0),
              reason: `Số chứng từ bị trùng trong kho lưu trữ (${v.voucher_name || v.voucher_type || 'NVK'})`,
            });
          });
      }

      const groupedPrefixes = {};
      monthVouchers.forEach((v) => {
        const vNo = v.voucher_no || v.code || '';
        const parts = vNo.split('-');
        if (parts.length >= 3) {
          const prefix = `${parts[0]}-${parts[1]}`;
          const seq = parseInt(parts[2], 10);
          if (!isNaN(seq)) {
            if (!groupedPrefixes[prefix]) groupedPrefixes[prefix] = [];
            groupedPrefixes[prefix].push(seq);
          }
        }
      });

      Object.entries(groupedPrefixes).forEach(([prefix, seqs]) => {
        seqs.sort((a, b) => a - b);
        for (let i = 0; i < seqs.length - 1; i++) {
          if (seqs[i + 1] - seqs[i] > 1) {
            details.push(
              `Nhảy cóc số hiệu chuỗi ${prefix}: Thiếu số giữa ${seqs[i]} và ${seqs[i + 1]}. Gợi ý: Bấm 'Đánh lại số tháng'.`
            );
            break;
          }
        }
      });

      status = duplicateNos.size > 0 ? 'ERROR' : details.length > 0 ? 'WARNING' : 'PASS';
    }

    results.push({
      id: 7,
      title: '7. Tính Liên Tục Của Số Hiệu Chứng Từ (voucherVault)',
      status,
      statusLabel: getStatusLabel(status),
      summary:
        status === 'PASS'
          ? `Số hiệu chứng từ liên tục (${monthVouchers.length} chứng từ), không trùng không nhảy cóc.`
          : status === 'UNVERIFIED'
          ? `Chưa có chứng từ trong kho lưu trữ (voucherVault) kỳ ${monthKey}.`
          : `${details.length} cảnh báo/lỗi về số hiệu chứng từ trong kho.`,
      details,
      offendingDocs,
      fixGuide:
        'Vào Kế toán Tổng hợp → Hệ thống TK & Khóa sổ → bấm nút "Đánh lại số chứng từ tháng" để tự động sắp xếp lại số hiệu liên tục không trùng lặp.',
      targetTab: 'COA_LOCK',
      targetRoute: '/accounting',
    });
  }

  // =========================================================================
  // CHỐT CHẶN 8: SỐ DƯ LẺ LÀM TRÒN 131-KL & KHỚP NỢ 632 ↔ CÓ 1561/1562
  // =========================================================================
  {
    const monthlyTolerance = Number(
      snapshot.monthly_rounding_tolerance ||
        snapshot.systemConfig?.accountingTax?.monthly_rounding_tolerance ||
        50000
    );
    const details = [];
    const offendingDocs = [];

    let dr131KL = 0;
    let cr131KL = 0;
    entriesInMonth.forEach((e) => {
      if (e.debit_account === '131-KL') dr131KL += getLineDebitAmount(e);
      if (e.credit_account === '131-KL') cr131KL += getLineCreditAmount(e);
    });
    const net131KL = dr131KL - cr131KL;
    const abs131KL = Math.abs(net131KL);

    let status = 'PASS';
    if (abs131KL > monthlyTolerance) {
      status = 'ERROR';
      details.push(
        `Số dư 131-KL cuối tháng (${net131KL > 0 ? 'Dư Nợ' : 'Dư Có'} ${abs131KL.toLocaleString('vi-VN')} ₫) vượt hạn mức làm tròn ${monthlyTolerance.toLocaleString('vi-VN')} ₫! Vui lòng kiểm tra đối soát ca.`
      );
      entriesInMonth
        .filter((e) => e.debit_account === '131-KL' || e.credit_account === '131-KL')
        .forEach((e) => {
          offendingDocs.push({
            docNo: e.voucher_no || e.id,
            date: e.entry_date,
            party: e.partner_name || '131-KL',
            amount: Number(e.amount || e.debit_amount || e.credit_amount || 0),
            reason: `${e.debit_account} / ${e.credit_account}: ${e.description || ''}`,
          });
        });
    } else if (abs131KL > 0) {
      status = 'WARNING';
      details.push(
        `Số dư 131-KL cuối tháng còn lẻ ${net131KL > 0 ? 'Dư Nợ' : 'Dư Có'} ${abs131KL.toLocaleString('vi-VN')} ₫ (trong dung sai <= ${monthlyTolerance.toLocaleString('vi-VN')} ₫). Bấm 'Tất toán lệch làm tròn 131-KL' tại tab Chốt kỳ.`
      );
    }

    // Tổng phát sinh Nợ 632 trong tháng
    const dr632 = entriesInMonth
      .filter((e) => e.debit_account === '632' || String(e.debit_account || '').startsWith('632'))
      .reduce((s, e) => s + getLineDebitAmount(e), 0);

    // Tách Có 1561 xuất sang 632 vs Có 1561 xuất nội bộ/hao hụt/trả NCC
    const cr1561Entries = entriesInMonth.filter((e) => e.credit_account === '1561' || e.credit_account === '156');
    const cr1561To632 = cr1561Entries
      .filter((e) => e.debit_account === '632' || String(e.debit_account || '').startsWith('632'))
      .reduce((s, e) => s + getLineCreditAmount(e), 0);
    const cr1561Non632Excluded = cr1561Entries
      .filter(
        (e) =>
          !(e.debit_account === '632' || String(e.debit_account || '').startsWith('632')) &&
          isNon632InventoryOut(e)
      )
      .reduce((s, e) => s + getLineCreditAmount(e), 0);
    const cr1561Total = cr1561Entries.reduce((s, e) => s + getLineCreditAmount(e), 0);
    const cr1561Unexplained = Math.max(0, cr1561Total - cr1561To632 - cr1561Non632Excluded);

    // Phân bổ Có 1562 sang 632
    const cr1562To632 = entriesInMonth
      .filter(
        (e) =>
          (e.credit_account === '1562' || String(e.credit_account || '').startsWith('1562')) &&
          (e.debit_account === '632' || String(e.debit_account || '').startsWith('632'))
      )
      .reduce((s, e) => s + getLineCreditAmount(e), 0);

    const expectedCogsFrom156 = cr1561To632 + cr1562To632;
    const cogsDiff = Math.abs(dr632 - expectedCogsFrom156);

    if (cr1561Unexplained > 1) {
      status = 'ERROR';
      details.push(
        `Phát sinh Có 1561 xuất kho chưa đối ứng đúng Nợ 632 (${cr1561Unexplained.toLocaleString('vi-VN')} ₫ không thuộc xuất bán 632 hay xuất nội bộ/hao hụt).`
      );
      offendingDocs.push({
        docNo: 'TK 632 / 1561',
        date: `${monthKey}-28`,
        party: 'Giá vốn BQGQ',
        amount: cr1561Unexplained,
        reason: 'Có phát sinh Có 1561 chưa kết chuyển vào Nợ 632 hoặc thiếu phân loại nội bộ/hao hụt.',
      });
    } else if (cogsDiff > 1) {
      status = 'ERROR';
      details.push(
        `Lệch Giá vốn Nợ 632 (${dr632.toLocaleString('vi-VN')} ₫) ≠ Có 1561→632 (${cr1561To632.toLocaleString('vi-VN')} ₫) + Có 1562→632 (${cr1562To632.toLocaleString('vi-VN')} ₫): Chênh lệch ${cogsDiff.toLocaleString('vi-VN')} ₫.`
      );
      offendingDocs.push({
        docNo: 'TK 632 vs 1561/1562',
        date: `${monthKey}-28`,
        party: 'Đối chiếu Giá vốn',
        amount: cogsDiff,
        reason: `Nợ 632 = ${dr632.toLocaleString('vi-VN')} ₫ ≠ Tổng Có 1561+1562 sang 632 = ${expectedCogsFrom156.toLocaleString('vi-VN')} ₫`,
      });
    } else if (dr632 === 0 && expectedCogsFrom156 === 0 && abs131KL === 0) {
      status = 'UNVERIFIED';
      details.push(`Chưa có phát sinh Nợ 632 và Có 1561/1562 xuất bán trong kỳ ${monthKey}.`);
    }

    results.push({
      id: 8,
      title: '8. Số Dư Lẻ Làm Tròn 131-KL & Khớp Xuất Kho Có 1561/1562 ↔ Nợ 632',
      status,
      statusLabel: getStatusLabel(status),
      cogsComparison: {
        dr632,
        cr1561To632,
        cr1562To632,
        cr1561Non632Excluded,
        cogsDiff,
      },
      summary:
        status === 'PASS'
          ? `131-KL sạch (0 ₫), Nợ 632 (${dr632.toLocaleString('vi-VN')} ₫) khớp Có 1561+1562.`
          : status === 'UNVERIFIED'
          ? `Chưa có phát sinh giá vốn 632 / xuất kho 1561 trong kỳ ${monthKey}.`
          : `${details.length} cảnh báo/lỗi về 131-KL hoặc đối chiếu Nợ 632 ↔ Có 1561/1562.`,
      details,
      offendingDocs,
      fixGuide:
        'Vào Kế toán Tổng hợp → Chốt Kỳ TT99 → bấm "Tất toán lệch làm tròn 131-KL", chạy "Tính & Hạch toán Giá vốn BQGQ" và phân bổ chi phí mua hàng 1562.',
      targetTab: 'PERIOD_CLOSING',
      targetRoute: '/accounting',
    });
  }

  const passedCount = results.filter((r) => r.status === 'PASS').length;
  const warningCount = results.filter((r) => r.status === 'WARNING').length;
  const errorCount = results.filter((r) => r.status === 'ERROR').length;
  const unverifiedCount = results.filter((r) => r.status === 'UNVERIFIED').length;

  return {
    monthKey,
    passedCount,
    warningCount,
    errorCount,
    unverifiedCount,
    totalCount: results.length,
    results,
  };
}
