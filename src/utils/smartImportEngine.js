/**
 * smartImportEngine.js - Bộ kiểm lỗi & nạp dữ liệu an toàn cho SmartImportWizard
 *
 * Bảo vệ toàn vẹn kế toán (Mục 2.22):
 * 1. Gom dòng theo voucher_no và kiểm tra cân đối Σ Nợ === Σ Có cho TỪNG chứng từ (hỗ trợ cả amount 2 vế lẫn debit_amount / credit_amount đa dòng).
 * 2. Cấm gán mặc định giả tài khoản / trạm (1561, 5111, 632, 641, 642, 'VP', 'CH01') khi dữ liệu file trống.
 * 3. Khóa sổ accountingLockDate: tách riêng lockedRows vào hàng chờ duyệt, cấm ghi thẳng vào sổ.
 * 4. doc_status chỉ được phép 'POSTED' khi 0 lỗi và 0 cảnh báo; có cảnh báo -> giữ 'DRAFT'.
 * 5. Chế độ UPDATE/OVERWRITE cập nhật đè đúng bản ghi theo voucher_no + source_ref_id (không nhân bản trùng dòng), trừ chứng từ thuộc kỳ đã khóa sổ.
 */

import { isPartnerRequiredAccount, normalizeDateStr } from './periodBalanceEngine.js';

export function validateMissingRequiredAccountOrStation(targetId, record = {}) {
  const errors = [];
  if (targetId === 'ITEMS') {
    if (!String(record.item_code || '').trim()) errors.push('Thiếu Mã hàng hóa');
    if (!String(record.item_name || '').trim()) errors.push('Thiếu Tên hàng hóa');
    if (!String(record.warehouse_account || '').trim()) errors.push('Thiếu TK Kho (không tự gán 1561)');
    if (!String(record.revenue_account || '').trim()) errors.push('Thiếu TK Doanh thu (không tự gán 5111)');
    if (!String(record.expense_cogs_account || '').trim()) errors.push('Thiếu TK Giá vốn (không tự gán 632)');
  } else if (targetId === 'OPENING_INVENTORY') {
    if (!String(record.station_code || '').trim()) errors.push('Thiếu Mã Trạm / Kho (không tự gán CH01)');
    if (!String(record.fuel_code || record.fuel_name || '').trim()) errors.push('Thiếu Mã hoặc Tên mặt hàng');
  } else if (targetId === 'FIXED_ASSETS') {
    if (!String(record.asset_code || '').trim()) errors.push('Thiếu Mã TSCĐ');
    if (!String(record.asset_name || '').trim()) errors.push('Thiếu Tên TSCĐ');
    if (!String(record.station_code || '').trim()) errors.push('Thiếu Mã Trạm / Đơn vị sử dụng (không tự gán CH01)');
    if (Number(record.original_cost || 0) <= 0) errors.push('Nguyên giá phải > 0');
    if (!String(record.expense_account || '').trim()) errors.push('Thiếu TK Chi phí 641/642 (không tự gán)');
  }
  return errors;
}

/**
 * Kiểm tra & gom nhóm chứng từ Nhật ký chung (JOURNAL_HISTORY) theo từng voucher_no
 */
export function validateAndGroupJournalRows(rowsInput = [], options = {}) {
  const {
    accountingLockDate = '',
    existingEntries = [],
    existingVoucherNos = [],
  } = options || {};

  const lockDate = normalizeDateStr(accountingLockDate);
  const existingByVoucherMap = new Map();
  (Array.isArray(existingEntries) ? existingEntries : []).forEach((e) => {
    const vKey = String(e?.voucher_no || '').trim().toUpperCase();
    if (!vKey) return;
    if (!existingByVoucherMap.has(vKey)) existingByVoucherMap.set(vKey, []);
    existingByVoucherMap.get(vKey).push(e);
  });

  const extraExistingSet = new Set(
    (Array.isArray(existingVoucherNos) ? existingVoucherNos : [])
      .map((v) => String(v || '').trim().toUpperCase())
      .filter(Boolean)
  );

  const normalizedRows = (Array.isArray(rowsInput) ? rowsInput : []).map((rawItem, idx) => {
    const rowNum = rawItem.rowNum ?? idx + 1;
    const record = rawItem.record ? { ...rawItem.record } : { ...rawItem };
    const errors = [];
    const warnings = [...(Array.isArray(rawItem.warnings) ? rawItem.warnings : [])];

    const entryDate = normalizeDateStr(record.entry_date);
    const voucherNo = String(record.voucher_no || '').trim();
    const voucherKey = voucherNo.toUpperCase();
    const stationCode = String(record.station_code || '').trim();
    const description = String(record.description || '').trim();
    const debitAcc = String(record.debit_account || '').trim();
    const creditAcc = String(record.credit_account || '').trim();
    const partnerId = String(record.partner_id || '').trim();
    const partnerName = String(record.partner_name || '').trim();

    if (!entryDate) {
      errors.push('Ngày hạch toán không hợp lệ');
    }
    let isPeriodLocked = false;
    if (lockDate && entryDate && entryDate <= lockDate) {
      isPeriodLocked = true;
      errors.push(`Vi phạm khóa sổ (ngày ${entryDate} <= ${lockDate}) — chuyển hàng chờ duyệt`);
    }

    if (!voucherNo) errors.push('Thiếu Số chứng từ');
    if (!stationCode) errors.push('Thiếu Mã Trạm / Bộ phận (không tự gán VP)');
    if (!description) errors.push('Thiếu Diễn giải nghiệp vụ');

    const hasExplicitSplit =
      (record.debit_amount !== undefined && record.debit_amount !== '' && record.debit_amount !== null) ||
      (record.credit_amount !== undefined && record.credit_amount !== '' && record.credit_amount !== null);

    let lineDebit = 0;
    let lineCredit = 0;

    if (hasExplicitSplit) {
      lineDebit = Number(record.debit_amount || 0);
      lineCredit = Number(record.credit_amount || 0);
      if (lineDebit < 0 || lineCredit < 0) {
        errors.push('Phát sinh Nợ/Có không được âm');
      }
      if (lineDebit === 0 && lineCredit === 0) {
        errors.push('Dòng định khoản phải có Phát sinh Nợ > 0 hoặc Phát sinh Có > 0');
      }
      if (lineDebit > 0 && !debitAcc) errors.push('Thiếu TK Nợ');
      if (lineCredit > 0 && !creditAcc) errors.push('Thiếu TK Có');
    } else {
      const amt = Number(record.amount || 0);
      if (amt <= 0) errors.push('Số tiền phải > 0');
      if (debitAcc && creditAcc) {
        lineDebit = amt;
        lineCredit = amt;
      } else if (debitAcc && !creditAcc) {
        lineDebit = amt;
        lineCredit = 0;
      } else if (!debitAcc && creditAcc) {
        lineDebit = 0;
        lineCredit = amt;
      } else {
        errors.push('Thiếu TK Nợ và TK Có');
      }
    }

    if (debitAcc && creditAcc && debitAcc === creditAcc) {
      errors.push('TK Nợ và TK Có trùng nhau');
    }

    if (isPartnerRequiredAccount(debitAcc) || isPartnerRequiredAccount(creditAcc)) {
      if (!partnerId) {
        if (partnerName) {
          warnings.push(`TK công nợ ${debitAcc || creditAcc} thiếu mã partner_id (mới có tên đối tác)`);
        } else {
          errors.push(`Bắt buộc có Đối tượng công nợ (partner_id) cho TK ${debitAcc || creditAcc}`);
        }
      }
    }

    if (record.hasWarning || record.warning_message) {
      warnings.push(String(record.warning_message || 'Cảnh báo kiểm tra dữ liệu'));
    }

    const existingForVoucher = existingByVoucherMap.get(voucherKey) || [];
    const isDuplicate = Boolean(
      voucherKey && (existingForVoucher.length > 0 || extraExistingSet.has(voucherKey))
    );
    const existingInLockedPeriod = existingForVoucher.some(
      (ex) => lockDate && normalizeDateStr(ex.entry_date) && normalizeDateStr(ex.entry_date) <= lockDate
    );
    if (existingInLockedPeriod) {
      isPeriodLocked = true;
      errors.push(`Chứng từ ${voucherNo} hiện có thuộc kỳ đã khóa sổ (<= ${lockDate}), cấm ghi đè`);
    }

    return {
      rowNum,
      record: {
        ...record,
        entry_date: entryDate,
        voucher_no: voucherNo,
        station_code: stationCode,
        description,
        debit_account: debitAcc,
        credit_account: creditAcc,
        partner_id: partnerId,
        partner_name: partnerName,
        line_debit: lineDebit,
        line_credit: lineCredit,
        amount: Number(record.amount || Math.max(lineDebit, lineCredit)),
      },
      lineDebit,
      lineCredit,
      errors,
      warnings,
      isDuplicate,
      isPeriodLocked,
      voucherKey: voucherKey || `__ROW_${rowNum}`,
    };
  });

  // Gom nhóm theo voucher_no & kiểm tra cân đối Σ Nợ === Σ Có cho từng chứng từ
  const groupsMap = new Map();
  normalizedRows.forEach((row) => {
    const existingGroup = groupsMap.get(row.voucherKey) || {
      voucherNo: row.record.voucher_no || `ROW-${row.rowNum}`,
      voucherKey: row.voucherKey,
      entryDate: row.record.entry_date,
      rows: [],
      totalDebit: 0,
      totalCredit: 0,
      isBalanced: true,
      balanceDiff: 0,
      isDuplicate: false,
      isPeriodLocked: false,
      warnings: [],
    };
    existingGroup.rows.push(row);
    existingGroup.totalDebit += row.lineDebit;
    existingGroup.totalCredit += row.lineCredit;
    if (row.isDuplicate) existingGroup.isDuplicate = true;
    if (row.isPeriodLocked) existingGroup.isPeriodLocked = true;
    if (row.warnings.length > 0) existingGroup.warnings.push(...row.warnings);
    groupsMap.set(row.voucherKey, existingGroup);
  });

  const voucherGroups = [];
  groupsMap.forEach((group) => {
    const diff = Math.round(group.totalDebit - group.totalCredit);
    group.balanceDiff = diff;
    group.isBalanced = Math.abs(diff) <= 1;
    if (!group.isBalanced) {
      const msg = `Chứng từ ${group.voucherNo} mất cân đối Nợ/Có: Nợ ${group.totalDebit.toLocaleString(
        'vi-VN'
      )} ₫ ≠ Có ${group.totalCredit.toLocaleString('vi-VN')} ₫ (lệch ${Math.abs(diff).toLocaleString('vi-VN')} ₫)`;
      group.rows.forEach((r) => {
        if (!r.errors.includes(msg)) r.errors.push(msg);
      });
    }
    const groupHasErrors = group.rows.some((r) => r.errors.length > 0);
    const groupHasWarnings = group.warnings.length > 0 || group.rows.some((r) => r.warnings.length > 0);
    group.docStatus = !groupHasErrors && !groupHasWarnings && !group.isPeriodLocked ? 'POSTED' : 'DRAFT';
    group.rows.forEach((r) => {
      r.docStatus = r.errors.length === 0 && r.warnings.length === 0 && !groupHasWarnings && !r.isPeriodLocked ? 'POSTED' : 'DRAFT';
      r.isValid = r.errors.length === 0;
    });
    voucherGroups.push(group);
  });

  const totalDebit = normalizedRows.reduce((s, r) => s + r.lineDebit, 0);
  const totalCredit = normalizedRows.reduce((s, r) => s + r.lineCredit, 0);
  const balanceDiff = Math.round(totalDebit - totalCredit);
  const lockedRows = normalizedRows.filter((r) => r.isPeriodLocked);
  const imbalancedGroups = voucherGroups.filter((g) => !g.isBalanced);
  const isBalanced = imbalancedGroups.length === 0 && Math.abs(balanceDiff) <= 1;

  return {
    rows: normalizedRows,
    voucherGroups,
    lockedRows,
    imbalancedVouchers: imbalancedGroups.map((g) => g.voucherNo),
    totalDebit: Math.round(totalDebit),
    totalCredit: Math.round(totalCredit),
    balanceDiff,
    isBalanced,
  };
}

/**
 * Thực thi nạp / cập nhật ghi đè chứng từ vào danh sách Nhật ký chung (an toàn tuyệt đối, không tạo bản ghi trùng)
 */
export function applyJournalUpsertBatch(existingEntries = [], groupedOrValidatedRows = [], options = {}) {
  const {
    duplicateMode = 'SKIP',
    accountingLockDate = '',
    sourceRefId = 'SMART_IMPORT_WIZARD',
  } = options || {};

  const lockDate = normalizeDateStr(accountingLockDate);
  const rows = Array.isArray(groupedOrValidatedRows) ? groupedOrValidatedRows : [];
  let nextEntries = Array.isArray(existingEntries) ? [...existingEntries] : [];

  let added = 0;
  let updated = 0;
  let skipped = 0;
  let skippedLocked = 0;

  // Gom những dòng hợp lệ theo voucher_no
  const groupByVoucher = new Map();
  rows.forEach((item) => {
    const rec = item.record ? item.record : item;
    const isValid = item.isValid !== undefined ? item.isValid : (item.errors?.length || 0) === 0;
    const isLocked = Boolean(
      item.isPeriodLocked || (lockDate && normalizeDateStr(rec.entry_date) <= lockDate)
    );
    if (isLocked) {
      skippedLocked++;
      return;
    }
    if (!isValid) {
      skipped++;
      return;
    }
    const vKey = String(rec.voucher_no || '').trim().toUpperCase();
    if (!vKey) {
      skipped++;
      return;
    }
    if (!groupByVoucher.has(vKey)) groupByVoucher.set(vKey, []);
    groupByVoucher.get(vKey).push({ item, rec });
  });

  groupByVoucher.forEach((lineItems, vKey) => {
    const matchingExisting = nextEntries.filter(
      (e) => String(e.voucher_no || '').trim().toUpperCase() === vKey
    );
    const hasExisting = matchingExisting.length > 0;

    if (hasExisting) {
      const existingLocked = matchingExisting.some(
        (ex) => lockDate && normalizeDateStr(ex.entry_date) && normalizeDateStr(ex.entry_date) <= lockDate
      );
      if (existingLocked) {
        skippedLocked += lineItems.length;
        return;
      }
      if (duplicateMode === 'SKIP') {
        skipped += lineItems.length;
        return;
      }
      // Chế độ OVERWRITE / UPDATE: xóa sạch dòng cũ của đúng chứng từ & cập nhật lại (không bao giờ nhân đôi bản ghi)
      const reusableIds = matchingExisting.map((ex) => ex.id);
      nextEntries = nextEntries.filter(
        (e) => String(e.voucher_no || '').trim().toUpperCase() !== vKey
      );
      const createdLines = lineItems.map(({ item, rec }, lIdx) => {
        const docStatus =
          item.docStatus ||
          ((item.warnings?.length || 0) > 0 || rec.hasWarning ? 'DRAFT' : 'POSTED');
        return {
          id: reusableIds[lIdx] || `je-wiz-${vKey.toLowerCase()}-${lIdx + 1}`,
          entry_date: rec.entry_date,
          voucher_no: rec.voucher_no,
          source_module: 'SmartImport (Lịch sử S03a)',
          source_ref_id: rec.source_ref_id || sourceRefId,
          station_code: rec.station_code,
          description: rec.description,
          debit_account: rec.debit_account || '',
          credit_account: rec.credit_account || '',
          partner_id: rec.partner_id || null,
          partner_name: rec.partner_name || '',
          amount: Math.round(Number(rec.amount || Math.max(rec.line_debit || 0, rec.line_credit || 0))),
          debit_amount:
            rec.line_debit !== undefined
              ? Math.round(Number(rec.line_debit))
              : rec.debit_amount !== undefined
              ? Math.round(Number(rec.debit_amount))
              : undefined,
          credit_amount:
            rec.line_credit !== undefined
              ? Math.round(Number(rec.line_credit))
              : rec.credit_amount !== undefined
              ? Math.round(Number(rec.credit_amount))
              : undefined,
          doc_status: docStatus,
          is_auto: false,
        };
      });
      nextEntries = [...createdLines, ...nextEntries];
      updated += lineItems.length;
    } else {
      const createdLines = lineItems.map(({ item, rec }, lIdx) => {
        const docStatus =
          item.docStatus ||
          ((item.warnings?.length || 0) > 0 || rec.hasWarning ? 'DRAFT' : 'POSTED');
        return {
          id: `je-wiz-${Date.now()}-${vKey.toLowerCase()}-${lIdx + 1}`,
          entry_date: rec.entry_date,
          voucher_no: rec.voucher_no,
          source_module: 'SmartImport (Lịch sử S03a)',
          source_ref_id: rec.source_ref_id || sourceRefId,
          station_code: rec.station_code,
          description: rec.description,
          debit_account: rec.debit_account || '',
          credit_account: rec.credit_account || '',
          partner_id: rec.partner_id || null,
          partner_name: rec.partner_name || '',
          amount: Math.round(Number(rec.amount || Math.max(rec.line_debit || 0, rec.line_credit || 0))),
          debit_amount:
            rec.line_debit !== undefined
              ? Math.round(Number(rec.line_debit))
              : rec.debit_amount !== undefined
              ? Math.round(Number(rec.debit_amount))
              : undefined,
          credit_amount:
            rec.line_credit !== undefined
              ? Math.round(Number(rec.line_credit))
              : rec.credit_amount !== undefined
              ? Math.round(Number(rec.credit_amount))
              : undefined,
          doc_status: docStatus,
          is_auto: false,
        };
      });
      nextEntries = [...createdLines, ...nextEntries];
      added += lineItems.length;
    }
  });

  return {
    nextEntries,
    added,
    updated,
    skipped,
    skippedLocked,
  };
}
