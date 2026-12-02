/**
 * ledgerGuards.js - Chốt chặn Sổ cái Append-Only, Khóa kỳ GMT+7 (fail-closed),
 * chống tái sử dụng số chứng từ, và validate chứng từ trước khi ghi Vault.
 */

export function parseVnDateToYmd(input) {
  if (input === null || input === undefined || input === '') return null;

  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) return null;
    const utcMs = input.getTime() + 7 * 3600 * 1000;
    const vn = new Date(utcMs);
    const y = vn.getUTCFullYear();
    const m = String(vn.getUTCMonth() + 1).padStart(2, '0');
    const d = String(vn.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  const raw = String(input).trim();
  if (!raw) return null;

  // DD/MM/YYYY hoặc DD-MM-YYYY
  const dmy = raw.match(/^(\d{1,2})[/\-](\d{1,2})[/\-](\d{4})(?:[T\s].*)?$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
      return null;
    }
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  // ISO Timestamp có chữ T / timezone -> quy đổi về GMT+7
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
    const dt = new Date(raw);
    if (Number.isNaN(dt.getTime())) return null;
    const vn = new Date(dt.getTime() + 7 * 3600 * 1000);
    const y = vn.getUTCFullYear();
    const m = String(vn.getUTCMonth() + 1).padStart(2, '0');
    const d = String(vn.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // YYYY-MM-DD hoặc YYYY/MM/DD
  const ymd = raw.match(/^(\d{4})[/\-](\d{1,2})[/\-](\d{1,2})(?:\s.*)?$/);
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]);
    const day = Number(ymd[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
      return null;
    }
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  return null;
}

/**
 * 2.21 / 6.5: Kiểm tra khóa kỳ kế toán chuẩn hóa YYYY-MM-DD (fail-closed nếu ngày không hợp lệ)
 */
export function checkPeriodLockedStrict(dateInput, lockDate) {
  const normalizedTarget = parseVnDateToYmd(dateInput);
  if (!normalizedTarget) {
    return true; // Fail-closed: ngày rỗng hoặc sai định dạng -> khóa, không cho ghi sổ
  }
  if (!lockDate || String(lockDate).trim() === '') {
    return false;
  }
  const normalizedLock = parseVnDateToYmd(lockDate);
  if (!normalizedLock) {
    return true; // Fail-closed nếu cấu hình lockDate bị hỏng
  }
  return normalizedTarget <= normalizedLock;
}

/**
 * P0 #13: Bắt buộc truyền kỳ YYYY-MM hợp lệ, cấm tự mặc định '2026-11'
 */
export function validateRequiredMonthKey(periodMonth) {
  if (!periodMonth || typeof periodMonth !== 'string') return null;
  const clean = periodMonth.trim();
  const m = clean.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  return m ? clean : null;
}

/**
 * P0 #9: Validate payload lưu chứng từ vào voucherVault — CẤM tự gán mặc định 'HSP-CH01', '1111', '131', amount=0
 */
export function validateVoucherVaultPayload(voucherData = {}) {
  const errors = [];
  const stationId = String(voucherData.station_id || '').trim();
  const debitAcc = String(voucherData.debit_account || '').trim();
  const creditAcc = String(voucherData.credit_account || '').trim();
  const amount = Number(voucherData.amount);

  if (!stationId) errors.push('Thiếu station_id (Trạm / Toàn công ty)');
  if (!debitAcc) errors.push('Thiếu debit_account (TK Nợ)');
  if (!creditAcc) errors.push('Thiếu credit_account (TK Có)');
  if (!Number.isFinite(amount) || amount <= 0) errors.push('Số tiền chứng từ (amount) phải > 0');

  if (errors.length > 0) {
    return {
      valid: false,
      errorCode: 'INVALID_VOUCHER_PAYLOAD',
      message: `Từ chối lưu chứng từ vào Kho chứng từ: ${errors.join('; ')}.`,
    };
  }
  return { valid: true };
}

/**
 * 2.18: Sinh số chứng từ đơn điệu tăng dựa trên High-Water Mark bền vững
 * (Local safeguard — khi chuyển Supabase NOTE 6 sẽ thay bằng PostgreSQL Sequence).
 */
export function nextMonotonicVoucherNo({
  voucherType = 'NVK',
  voucherDate,
  voucherVault = [],
  highWaterMarks = {},
} = {}) {
  const parsedYmd = parseVnDateToYmd(voucherDate) || parseVnDateToYmd(new Date());
  const yy = parsedYmd.slice(2, 4);
  const mm = parsedYmd.slice(5, 7);
  const prefix = `${voucherType}-${yy}${mm}-`;

  const list = Array.isArray(voucherVault) ? voucherVault : [];
  const matchingSeqs = list
    .filter((v) => String(v?.voucher_no || '').startsWith(prefix))
    .map((v) => {
      const suffix = String(v.voucher_no || '').slice(prefix.length);
      const n = parseInt(suffix, 10);
      return Number.isNaN(n) ? 0 : n;
    });

  const maxInData = matchingSeqs.length > 0 ? Math.max(...matchingSeqs) : 0;
  const savedHwm = Number(highWaterMarks?.[prefix] || 0);
  const nextSeq = Math.max(maxInData, savedHwm) + 1;
  const voucherNo = `${prefix}${String(nextSeq).padStart(4, '0')}`;

  return {
    prefix,
    nextSeq,
    voucherNo,
    nextHighWaterMarks: {
      ...(highWaterMarks || {}),
      [prefix]: nextSeq,
    },
  };
}

/**
 * 2.19: Chặn xóa cứng bút toán đã POSTED hoặc bút toán tự động (is_auto === true)
 */
export function validateDeleteManualJournal({ entry, lockDate, user } = {}) {
  if (!['DIRECTOR', 'ACCOUNTANT'].includes(user?.role_code)) {
    return { success: false, errorCode: 'FORBIDDEN_ROLE', message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền xử lý bút toán!' };
  }
  if (!entry) {
    return { success: false, errorCode: 'NOT_FOUND', message: 'Không tìm thấy bút toán!' };
  }
  if (entry.is_auto === true) {
    return {
      success: false,
      errorCode: 'IMMUTABLE_LEDGER_USE_REVERSAL',
      message: 'IMMUTABLE_LEDGER_USE_REVERSAL: Không được phép xóa cứng bút toán sinh tự động (is_auto)! Vui lòng lập bút toán đảo/điều chỉnh.',
    };
  }
  const st = String(entry.doc_status || 'POSTED').trim().toUpperCase();
  if (st === 'POSTED') {
    return {
      success: false,
      errorCode: 'IMMUTABLE_LEDGER_USE_REVERSAL',
      message: 'IMMUTABLE_LEDGER_USE_REVERSAL: Sổ cái bất biến (append-only) — cấm xóa cứng bút toán đã ghi sổ POSTED! Vui lòng dùng bút toán đảo Điều 27.',
    };
  }
  if (checkPeriodLockedStrict(entry.entry_date, lockDate)) {
    return {
      success: false,
      errorCode: 'PERIOD_LOCKED',
      message: `Kỳ kế toán ngày ${entry.entry_date} đã bị khóa sổ!`,
    };
  }
  return { success: true };
}

/**
 * 2.20: Chặn đảo bút toán 2 lần & khóa kỳ 2 đầu
 */
export function validateReversalOrAdjustment({
  originalEntry,
  adjustmentDate,
  lockDate,
  user,
} = {}) {
  if (!['DIRECTOR', 'ACCOUNTANT'].includes(user?.role_code)) {
    return {
      success: false,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'Chỉ Giám đốc hoặc Kế toán mới có quyền lập bút toán điều chỉnh Điều 27!',
    };
  }
  if (!originalEntry) {
    return { success: false, errorCode: 'NOT_FOUND', message: 'Không tìm thấy bút toán gốc cần điều chỉnh!' };
  }
  if (
    originalEntry.is_reversed === true ||
    Boolean(originalEntry.reversed_by) ||
    Boolean(originalEntry.reversed_by_voucher_no)
  ) {
    return {
      success: false,
      errorCode: 'ALREADY_REVERSED',
      message: `ALREADY_REVERSED: Bút toán ${originalEntry.voucher_no || originalEntry.id} đã được đảo trước đó (${originalEntry.reversed_by || originalEntry.reversed_by_voucher_no})!`,
    };
  }
  if (checkPeriodLockedStrict(adjustmentDate, lockDate)) {
    return {
      success: false,
      errorCode: 'PERIOD_LOCKED',
      message: `Ngày hạch toán điều chỉnh ${adjustmentDate || '(trống)'} thuộc kỳ kế toán đã khóa sổ (hoặc không hợp lệ). Chọn ngày ở kỳ đang mở!`,
    };
  }

  const originalLocked = checkPeriodLockedStrict(originalEntry.entry_date, lockDate);
  return {
    success: true,
    originalPeriodLocked: originalLocked,
  };
}
