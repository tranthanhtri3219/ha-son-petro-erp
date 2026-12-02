import { getTodayVN } from './vnDate.js';

export function calculateVietnamPIT2026(taxableIncome) {
  const income = Math.max(0, Number(taxableIncome || 0));
  if (income <= 0) return 0;
  if (income <= 5000000) return Math.round(income * 0.05);
  if (income <= 10000000) return Math.round(income * 0.1 - 250000);
  if (income <= 18000000) return Math.round(income * 0.15 - 750000);
  if (income <= 32000000) return Math.round(income * 0.2 - 1650000);
  if (income <= 52000000) return Math.round(income * 0.25 - 3250000);
  if (income <= 80000000) return Math.round(income * 0.3 - 5850000);
  return Math.round(income * 0.35 - 9850000);
}

export function lookupTankBaremLiters(points = [], dipValue = 0) {
  if (dipValue === null || dipValue === undefined || dipValue === '') return 0;
  const dip = Number(dipValue);
  if (!Array.isArray(points) || points.length === 0 || !Number.isFinite(dip) || dip < 0) return 0;

  const getDip = (p) => Number(p?.dip ?? p?.dip_mm ?? 0);
  const getLiters = (p) => Number(p?.liters ?? p?.volume_liters ?? 0);

  const sorted = [...points].sort((a, b) => getDip(a) - getDip(b));
  if (dip <= getDip(sorted[0])) return getLiters(sorted[0]);
  if (dip >= getDip(sorted[sorted.length - 1])) {
    return getLiters(sorted[sorted.length - 1]);
  }

  for (let i = 0; i < sorted.length - 1; i++) {
    const p1 = sorted[i];
    const p2 = sorted[i + 1];
    const d1 = getDip(p1);
    const d2 = getDip(p2);
    const l1 = getLiters(p1);
    const l2 = getLiters(p2);

    if (dip >= d1 && dip <= d2) {
      if (d2 === d1) return l1;
      const interpolated = l1 + ((dip - d1) / (d2 - d1)) * (l2 - l1);
      return Number(interpolated.toFixed(1));
    }
  }
  return 0;
}

export const calculateEmployeeAttendanceSummary = (
  monthKey,
  empKey,
  systemConfig = {},
  attendanceMatrices = {}
) => {
  if (!monthKey || !empKey) {
    return {
      paidDays: 0,
      nightShiftDays: 0,
      leaveDays: 0,
      holidayDays: 0,
      unpaidDays: 0,
      bhxhDays: 0,
      ot150Hours: 0,
      ot200Hours: 0,
      ot300Hours: 0,
      totalLateMinutes: 0,
    };
  }

  const [yearStr, monthStr] = String(monthKey).split('-');
  const year = parseInt(yearStr, 10) || 2026;
  const month = parseInt(monthStr, 10) || 11;
  const daysInMonth = new Date(year, month, 0).getDate();

  const monthData = attendanceMatrices?.[monthKey] || {};
  const empRecords = monthData?.records?.[empKey] || {};

  let paidDays = 0;
  let nightShiftDays = 0;
  let leaveDays = 0;
  let holidayDays = 0;
  let unpaidDays = 0;
  let bhxhDays = 0;
  let ot150Hours = 0;
  let ot200Hours = 0;
  let ot300Hours = 0;
  let totalLateMinutes = 0;

  for (let day = 1; day <= daysInMonth; day++) {
    const cell = empRecords[day] || {};
    const code = String(cell.code || '').trim().toUpperCase();
    const otHours = Math.max(0, Number(cell.otHours || 0));
    const lateMinutes = Math.max(0, Number(cell.lateMinutes || 0));

    totalLateMinutes += lateMinutes;

    // Phân loại công hưởng lương
    if (code === 'X' || code === 'C1' || code === 'C2') {
      paidDays += 1.0;
    } else if (code === 'X/2') {
      paidDays += 0.5;
    } else if (code === 'C3') {
      paidDays += 1.0;
      nightShiftDays += 1.0; // Ca đêm: +1.0 ngày lương + 1 ngày phụ cấp ca đêm
    } else if (code === 'P') {
      paidDays += 1.0;
      leaveDays += 1.0;
    } else if (code === 'L') {
      paidDays += 1.0;
      holidayDays += 1.0;
    } else if (code === 'K') {
      unpaidDays += 1.0;
    } else if (code === 'BH') {
      bhxhDays += 1.0;
    }

    // Phân loại giờ tăng ca (OT) theo ngày trong tuần & ngày lễ
    if (otHours > 0) {
      if (code === 'L') {
        ot300Hours += otHours;
      } else {
        const dow = new Date(year, month - 1, day).getDay();
        if (dow === 0) {
          ot200Hours += otHours; // Chủ nhật
        } else {
          ot150Hours += otHours; // Thứ 2 - Thứ 7
        }
      }
    }
  }

  return {
    paidDays,
    nightShiftDays,
    leaveDays,
    holidayDays,
    unpaidDays,
    bhxhDays,
    ot150Hours,
    ot200Hours,
    ot300Hours,
    totalLateMinutes,
  };
};

export function normalizeVndPrice(rawVal, fallback = 20000) {
  if (rawVal === null || rawVal === undefined || rawVal === '') return fallback;
  if (typeof rawVal === 'string') {
    const clean = rawVal.trim().replace(/\s+/g, '');
    if (/^\d{1,3}([.,]\d{3})+$/.test(clean)) {
      return Number(clean.replace(/[.,]/g, ''));
    }
  }
  const num = Number(rawVal);
  if (Number.isNaN(num) || num <= 0) return fallback;
  if (num > 0 && num < 100) {
    return Math.round(num * 1000);
  }
  return Math.round(num);
}

function computeMeterDeltaWithRollover(openVal, closeVal, meterMax = 0, explicitRollover = false) {
  if (!Number.isFinite(openVal) || !Number.isFinite(closeVal)) return 0;
  if (closeVal >= openVal) return closeVal - openVal;
  if (meterMax > 0 && (explicitRollover || openVal >= meterMax * 0.8)) {
    return Math.max(0, meterMax - openVal + closeVal);
  }
  return 0;
}

export function computeNozzleReading(nz, retailPrices = {}) {
  const mechOpen = Number(nz.mech_open ?? 0);
  const mechClose = Number(nz.mech_close ?? 0);
  const elecOpen = Number(nz.elec_open ?? 0);
  const elecClose = Number(nz.elec_close ?? 0);
  const venting = Number(nz.venting_liters ?? 0);
  const calibrationReturn = Number(nz.calibration_return_liters ?? 0);
  const meterMax = Number(nz.meter_max_value ?? 0);
  const isInternal = Boolean(nz.is_internal);

  const rawMechLiters = computeMeterDeltaWithRollover(
    mechOpen,
    mechClose,
    meterMax,
    Boolean(nz.is_rollover || nz.is_mech_rollover)
  );
  const rawElecLiters = computeMeterDeltaWithRollover(
    elecOpen,
    elecClose,
    meterMax,
    Boolean(nz.is_rollover || nz.is_elec_rollover)
  );

  const mech_liters = Math.max(0, Number(rawMechLiters.toFixed(3)));
  const net_mech_liters = Math.max(0, Number((mech_liters - venting - calibrationReturn).toFixed(3)));
  const sold_liters = Math.max(0, Number((rawElecLiters - venting - calibrationReturn).toFixed(3)));
  const diff_mech_elec = Number((sold_liters - net_mech_liters).toFixed(3));

  const resolvedPrice = isInternal ? 0 : normalizeVndPrice(nz.locked_unit_price || nz.unit_price || retailPrices[nz.fuel_type], 19845);
  const amount = isInternal ? 0 : Math.round(sold_liters * resolvedPrice);

  return {
    ...nz,
    is_internal: isInternal,
    meter_max_value: meterMax > 0 ? meterMax : nz.meter_max_value,
    mech_open: mechOpen,
    mech_close: mechClose,
    mech_liters,
    net_mech_liters,
    elec_open: elecOpen,
    elec_close: elecClose,
    raw_elec_liters: Number(rawElecLiters.toFixed(3)),
    venting_liters: venting,
    calibration_return_liters: calibrationReturn,
    calibration_reason: nz.calibration_reason || nz.calibration_note || '',
    calibration_note: nz.calibration_note || nz.calibration_reason || '',
    calibration_evidence_img: nz.calibration_evidence_img || null,
    sold_liters,
    unit_price: resolvedPrice,
    locked_unit_price: nz.locked_unit_price || resolvedPrice,
    price_adjustment_id: nz.price_adjustment_id || null,
    amount,
    diff_mech_elec,
  };
}

export function computeShiftMetrics(rawShift, retailPrices = {}) {
  const nozzle_readings = (rawShift.nozzle_readings || []).map((nz) => computeNozzleReading(nz, retailPrices));
  const lube_sales = (rawShift.lube_sales || []).map((lb) => {
    const qty = Number(lb.quantity || 0);
    const price = normalizeVndPrice(lb.unit_price, 56000);
    return { ...lb, quantity: qty, unit_price: price, amount: Math.round(qty * price) };
  });
  const shift_credit_items = (rawShift.shift_credit_items || []).map((cr) => {
    const vol = Number(cr.volume_liters || 0);
    const price = normalizeVndPrice(cr.unit_price || retailPrices[cr.fuel_type], 26822);
    const amt = vol > 0 ? Math.round(vol * price) : Number(cr.amount || 0);
    return { ...cr, volume_liters: vol, unit_price: price, amount: amt };
  });

  const fuel_revenue = nozzle_readings.reduce((sum, n) => sum + n.amount, 0);
  const lube_revenue = lube_sales.reduce((sum, l) => sum + l.amount, 0);
  const egas_revenue = fuel_revenue + lube_revenue;
  const credit_sales_amount = shift_credit_items.length > 0 ? shift_credit_items.reduce((sum, c) => sum + c.amount, 0) : Number(rawShift.credit_sales_amount || 0);

  const opening_cash_balance = Number(rawShift.opening_cash_balance || 0);
  const customer_bank_transfer = Number(rawShift.customer_bank_transfer || 0);
  const pump_calibration_amount = Number(rawShift.pump_calibration_amount || 0);
  const shift_expense_amount = Number(rawShift.shift_expense_amount || 0);
  const debt_collected_amount = Number(rawShift.debt_collected_amount || 0);
  const bank_deposited = Number(rawShift.bank_deposited || 0);

  const cash_handed_over =
    opening_cash_balance + egas_revenue - credit_sales_amount - customer_bank_transfer - pump_calibration_amount - shift_expense_amount + debt_collected_amount - bank_deposited;

  const bank_deposit_status = rawShift.bank_deposit_status === 'CONFIRMED'
    ? 'CONFIRMED'
    : (rawShift.bank_deposit_status === 'PENDING_CONFIRM' || rawShift.bank_deposit_status === 'PENDING_BANK_CONFIRM' || bank_deposited > 0
      ? 'PENDING_CONFIRM'
      : null);
  const deposit_receipt_img = rawShift.deposit_receipt_img || null;
  const mech_meter_img = rawShift.mech_meter_img || null;
  const bank_confirmed_at = rawShift.bank_confirmed_at || null;
  const bank_confirmed_by = rawShift.bank_confirmed_by || null;
  const target_bank_account = rawShift.target_bank_account || null;

  return {
    ...rawShift,
    opening_cash_balance,
    fuel_revenue,
    lube_revenue,
    egas_revenue,
    credit_sales_amount,
    customer_bank_transfer,
    pump_calibration_amount,
    shift_expense_amount,
    debt_collected_amount,
    bank_deposited,
    bank_deposit_status,
    deposit_receipt_img,
    mech_meter_img,
    bank_confirmed_at,
    bank_confirmed_by,
    target_bank_account,
    cash_handed_over,
    nozzle_readings,
    lube_sales,
    shift_credit_items,
  };
}

export function computeTransactionRecord(rawTx) {
  const isPickup = rawTx.tx_type === 'FUEL_PICKUP';
  const vol = isPickup ? Number(rawTx.volume_liters || 0) : 0;
  const price = isPickup ? normalizeVndPrice(rawTx.unit_price, 0) : 0;
  const exactInvoice = Number(rawTx.exact_invoice_amount || 0);

  let amount = 0;
  let rounding_diff = 0;

  if (isPickup) {
    const calculatedAmount = Math.round(vol * price);
    if (exactInvoice > 0) {
      amount = Math.round(exactInvoice);
      rounding_diff = exactInvoice - calculatedAmount;
    } else {
      amount = calculatedAmount > 0 ? calculatedAmount : Math.round(Number(rawTx.amount || 0));
      rounding_diff = Number(rawTx.rounding_diff || 0);
    }
  } else {
    amount = Math.round(Number(rawTx.amount || 0));
    rounding_diff = Number(rawTx.rounding_diff || 0);
  }

  return {
    ...rawTx,
    volume_liters: vol,
    unit_price: price,
    exact_invoice_amount: exactInvoice,
    amount,
    rounding_diff,
  };
}

export function recalculateCustomersWithTransactions(rawCustomers, transactions, currentDate = getTodayVN()) {
  const curTime = new Date(currentDate).getTime();

  return rawCustomers.map((cust) => {
    const custTxs = transactions.filter(
      (t) => Number(t.customer_id) === Number(cust.id) || (cust.customer_code && t.customer_code === cust.customer_code)
    );
    const totalPickup = custTxs.filter((t) => t.tx_type === 'FUEL_PICKUP').reduce((sum, t) => sum + Number(t.amount || 0), 0);
    const totalPickupLiters = custTxs.filter((t) => t.tx_type === 'FUEL_PICKUP').reduce((sum, t) => sum + Number(t.volume_liters || 0), 0);
    const totalPaid = custTxs.filter((t) => t.tx_type === 'PAYMENT').reduce((sum, t) => sum + Number(t.amount || 0), 0);
    const opening = Number(cust.opening_debt || 0);
    const current_debt = Math.max(0, opening + totalPickup - totalPaid);
    const limit = Number(cust.credit_limit || 0);
    const limitLiters = Number(cust.credit_limit_liters || 0);
    const isRetail = Boolean(cust.is_retail_pool || cust.customer_code === 'KH-LE');
    const termDays = Number(cust.payment_term_days || 0);

    // FIFO check for unpaid / overdue transactions
    let paidRemains = totalPaid;
    const pickups = custTxs
      .filter((t) => t.tx_type === 'FUEL_PICKUP')
      .sort((a, b) => (a.tx_date || '').localeCompare(b.tx_date || ''));

    const unpaid_invoices = [];
    let has_overdue_invoice = false;
    for (const p of pickups) {
      const pAmt = Number(p.amount || 0);
      if (paidRemains >= pAmt) {
        paidRemains -= pAmt;
      } else {
        const remainingAmt = pAmt - paidRemains;
        paidRemains = 0;
        const dueTime = p.tx_date && termDays > 0 ? new Date(p.tx_date).getTime() + termDays * 86400000 : null;
        const isOverdue = dueTime ? curTime > dueTime : false;
        if (isOverdue) has_overdue_invoice = true;
        unpaid_invoices.push({ ...p, unpaid_amount: remainingAmt, is_overdue: isOverdue });
      }
    }

    const is_locked = cust.manual_unlock
      ? false
      : Boolean(cust.manual_lock) ||
        (limit > 0 && current_debt > limit) ||
        (limitLiters > 0 && totalPickupLiters > limitLiters) ||
        has_overdue_invoice;

    return {
      ...cust,
      opening_debt: opening,
      credit_limit: limit,
      credit_limit_liters: limitLiters,
      current_debt,
      current_liters: totalPickupLiters,
      is_retail_pool: isRetail,
      transactions: custTxs,
      unpaid_invoices,
      has_overdue_invoice,
      is_locked,
    };
  });
}

export function checkCreditEligibility(customer, newAmount = 0, newLiters = 0, currentDate = getTodayVN()) {
  const reasons = [];
  if (!customer) {
    return { allowed: false, reasons: ['Không tìm thấy thông tin khách hàng'] };
  }

  // Tầng 1: Vượt trần tiền nợ credit_limit
  const creditLimit = Number(customer.credit_limit || 0);
  const currentDebt = Number(customer.current_debt || 0);
  const addAmount = Number(newAmount || 0);
  if (creditLimit > 0 && currentDebt + addAmount > creditLimit) {
    reasons.push(
      `Tầng 1 (Hạn mức tiền nợ): Dư nợ sau giao dịch (${Math.round(currentDebt + addAmount).toLocaleString('vi-VN')} đ) vượt trần quy định (${creditLimit.toLocaleString('vi-VN')} đ)`
    );
  }

  // Tầng 2: Vượt trần khối lượng lít credit_limit_liters
  const creditLimitLiters = Number(customer.credit_limit_liters || 0);
  const currentLiters = Number(customer.current_liters || 0);
  const addLiters = Number(newLiters || 0);
  if (creditLimitLiters > 0 && currentLiters + addLiters > creditLimitLiters) {
    reasons.push(
      `Tầng 2 (Hạn mức lít xăng dầu): Khối lượng sau lấy hàng (${(currentLiters + addLiters).toLocaleString('vi-VN')} L) vượt trần (${creditLimitLiters.toLocaleString('vi-VN')} L)`
    );
  }

  // Tầng 3: Có hóa đơn chưa thanh toán quá hạn payment_term_days
  const termDays = Number(customer.payment_term_days || 0);
  if (termDays > 0) {
    const curTime = new Date(currentDate).getTime();
    if (customer.unpaid_invoices && Array.isArray(customer.unpaid_invoices)) {
      const overdue = customer.unpaid_invoices.filter((inv) => {
        if (!inv.tx_date) return false;
        const dueTime = new Date(inv.tx_date).getTime() + termDays * 86400000;
        return curTime > dueTime;
      });
      if (overdue.length > 0) {
        reasons.push(
          `Tầng 3 (Quá hạn thanh toán): Tồn tại ${overdue.length} chuyến hàng chưa thanh toán quá hạn ${termDays} ngày (${overdue.map((o) => o.voucher_code || o.invoice_code || o.tx_date).slice(0, 3).join(', ')})`
        );
      }
    } else if (customer.transactions && Array.isArray(customer.transactions)) {
      let paidRemains = customer.transactions
        .filter((t) => t.tx_type === 'PAYMENT')
        .reduce((s, t) => s + Number(t.amount || 0), 0);

      const pickups = customer.transactions
        .filter((t) => t.tx_type === 'FUEL_PICKUP')
        .sort((a, b) => (a.tx_date || '').localeCompare(b.tx_date || ''));

      const overduePickups = [];
      for (const p of pickups) {
        const pAmt = Number(p.amount || 0);
        if (paidRemains >= pAmt) {
          paidRemains -= pAmt;
        } else {
          paidRemains = 0;
          if (p.tx_date) {
            const dueTime = new Date(p.tx_date).getTime() + termDays * 86400000;
            if (curTime > dueTime) {
              overduePickups.push(p);
            }
          }
        }
      }

      if (overduePickups.length > 0) {
        reasons.push(
          `Tầng 3 (Quá hạn thanh toán): Tồn tại ${overduePickups.length} chuyến hàng quá hạn ${termDays} ngày (${overduePickups.map((o) => o.voucher_code || o.invoice_code || o.tx_date).slice(0, 3).join(', ')})`
        );
      }
    } else if (customer.has_overdue_invoice) {
      reasons.push(`Tầng 3 (Quá hạn thanh toán): Khách hàng có khoản nợ quá hạn thanh toán quy định ${termDays} ngày.`);
    }
  }

  // Khóa thủ công từ Ban Giám đốc (nếu có)
  if (customer.manual_lock && !customer.manual_unlock) {
    reasons.push('Khách hàng đang bị khóa công nợ thủ công theo chỉ đạo Ban Giám đốc');
  }

  return {
    allowed: reasons.length === 0,
    reasons,
  };
}

export function enrichTankMetrics(log) {
  const opening = Number(log.opening_liters || 0);
  const imported = Number(log.imported_liters || 0);
  const sold = Number(log.egas_sold_liters || 0);
  const actual = Number(log.actual_closing_liters || 0);
  const allowedPct = Number(log.allowed_loss_percent ?? 0.12);

  const book_closing = Number((opening + imported - sold).toFixed(3));
  const diff_actual_vs_book = Number((actual - book_closing).toFixed(3));
  const loss_liters = Math.max(0, Number((book_closing - actual).toFixed(3)));
  const totalPool = opening + imported > 0 ? opening + imported : 1;
  const loss_percent = Number(((loss_liters / totalPool) * 100).toFixed(3));
  const is_exceeded = loss_percent > allowedPct;

  return { ...log, book_closing, diff_actual_vs_book, loss_liters, loss_percent, is_exceeded };
}

export function cleanTaxCode(taxCode) {
  if (!taxCode) return '';
  return String(taxCode).trim().replace(/[^\d-]/g, '');
}

// Helper tự động rút gọn tên đối tác chuẩn doanh nghiệp
export function generateShortPartnerName(fullName = '') {
  if (!fullName) return '';
  let name = String(fullName).trim();
  name = name.replace(/^(CÔNG TY TNHH MTV|CÔNG TY TNHH TM DV VÀ VẬN TẢI|CÔNG TY TNHH TM DV|CÔNG TY TNHH|CÔNG TY CP|CÔNG TY CỔ PHẦN|TỔNG CÔNG TY|CHI NHÁNH TỔNG CTY|CHI NHÁNH|DOANH NGHIỆP TƯ NHÂN|DNTN)\s+/i, '');
  name = name.replace(/\s*-\s*CTCP.*$/i, '');
  return name.trim() || fullName;
}

export const calculateDocDaysLeft = (expiryDateStr) => {
  if (!expiryDateStr) return 999;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const expiry = new Date(expiryDateStr);
  expiry.setHours(0, 0, 0, 0);
  const diffTime = expiry.getTime() - today.getTime();
  return Math.ceil(diffTime / (1000 * 60 * 60 * 24));
};

export const calculateLoanDaysLeft = (dueDateStr) => {
  if (!dueDateStr) return 999;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const due = new Date(dueDateStr);
  due.setHours(0, 0, 0, 0);
  const diffTime = due.getTime() - today.getTime();
  return Math.ceil(diffTime / (1000 * 60 * 60 * 24));
};

export const calculateLoanInterest = (principal, yearlyRate, disburseDate, dueDate) => {
  if (!principal || !yearlyRate) return 0;
  const d1 = new Date(disburseDate);
  const d2 = new Date(dueDate);
  const days = Math.max(1, Math.round((d2 - d1) / (1000 * 60 * 60 * 24)));
  return Math.round(Number(principal) * (Number(yearlyRate) / 100) * (days / 365));
};

export const computeComplianceAndDebtAlerts = (complianceDocs = [], bankLoans = [], currentUser = null) => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const role = currentUser?.role_code || '';
  const userStationId = currentUser?.station_id;

  const alerts = [];

  // 1. Hồ sơ pháp lý & Kiểm định thiết bị trạm xăng dầu
  (Array.isArray(complianceDocs) ? complianceDocs : []).forEach((doc) => {
    // Role filter: Nếu là Cửa hàng trưởng (STATION_MGR) thì chỉ xem trạm được phân công (hỗ trợ UUID)
    if (role === 'STATION_MGR' && userStationId && String(doc.station_id ?? '') !== String(userStationId ?? '')) {
      return;
    }

    if (!doc.expiry_date) return;
    const exp = new Date(doc.expiry_date);
    exp.setHours(0, 0, 0, 0);
    const diffTime = exp.getTime() - today.getTime();
    const daysRemaining = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    let tier = null;
    let severity = 'NORMAL';
    if (daysRemaining < 0) {
      tier = 'EXPIRED';
      severity = 'CRITICAL';
    } else if (daysRemaining <= 15) {
      tier = 'URGENT';
      severity = 'HIGH';
    } else if (daysRemaining <= 30) {
      tier = 'WARNING';
      severity = 'MEDIUM';
    }

    if (tier) {
      alerts.push({
        id: `alert-doc-${doc.id}`,
        type: 'COMPLIANCE',
        tier,
        severity,
        title: `${doc.doc_no || 'Hồ sơ pháp lý'} (${doc.station_code || 'Toàn trạm'})`,
        description: doc.note || `Hồ sơ kiểm định/pháp lý (${doc.doc_type})`,
        expiry_date: doc.expiry_date,
        daysRemaining,
        station_id: doc.station_id,
        station_code: doc.station_code,
        target_tab: 'Compliance',
      });
    }
  });

  // 2. Vay ngân hàng & Khế ước nhận nợ (Chỉ DIRECTOR và ACCOUNTANT được xem, STATION_MGR ẩn hoàn toàn)
  if (['DIRECTOR', 'ACCOUNTANT'].includes(role) || !role) {
    (Array.isArray(bankLoans) ? bankLoans : []).forEach((loan) => {
      if (loan.status === 'SETTLED' || loan.status === 'PAID' || !loan.due_date) return;
      const due = new Date(loan.due_date);
      due.setHours(0, 0, 0, 0);
      const diffTime = due.getTime() - today.getTime();
      const daysRemaining = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

      let tier = null;
      let severity = 'NORMAL';
      if (daysRemaining < 0) {
        tier = 'EXPIRED';
        severity = 'CRITICAL';
      } else if (daysRemaining <= 15) {
        tier = 'URGENT';
        severity = 'HIGH';
      } else if (daysRemaining <= 30) {
        tier = 'WARNING';
        severity = 'MEDIUM';
      }

      if (tier) {
        alerts.push({
          id: `alert-loan-${loan.id}`,
          type: 'LOAN',
          tier,
          severity,
          title: `Đáo hạn vay ${loan.bank_name}: HĐ ${loan.contract_no}`,
          description: `Nợ gốc: ${(Number(loan.principal_amount || 0)).toLocaleString('vi-VN')} đ (LS: ${loan.interest_rate_yearly}%/năm)`,
          expiry_date: loan.due_date,
          daysRemaining,
          station_id: null,
          station_code: 'TOAN_CTY',
          target_tab: 'BankingLoans',
        });
      }
    });
  }

  // Sắp xếp: Quá hạn (âm) lên đầu, tiếp đến các khoản cận ngày nhất
  alerts.sort((a, b) => a.daysRemaining - b.daysRemaining);

  const criticalCount = alerts.filter((a) => a.tier === 'EXPIRED').length;
  const urgentCount = alerts.filter((a) => a.tier === 'URGENT').length;
  const warningCount = alerts.filter((a) => a.tier === 'WARNING').length;

  return {
    alerts,
    totalCount: alerts.length,
    criticalCount,
    urgentCount,
    warningCount,
  };
};
