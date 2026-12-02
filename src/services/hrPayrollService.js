import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { getLastDayOfMonth } from '../utils/vnDate.js';
import { validateStaffPayload } from '../utils/securityGuards.js';
import {
  buildServiceResponse,
  getPaginationRange,
  invalidateCachePrefix,
  writeAuditLog,
} from './serviceUtils.js';

const SENSITIVE_HR_ROLES = new Set(['DIRECTOR', 'ACCOUNTANT']);

// =============================================================================
// 1. CHINH SACH LUONG & THUE TNCN 2026 (DOC UU TIEN TU system_configs.extra_config)
// =============================================================================

export const DEFAULT_PAYROLL_POLICY_2026 = {
  base_statutory_salary: 2340000, // Lương cơ sở (LCS)
  regional_min_wage: 5310000, // Lương tối thiểu vùng I 2026 (LTTV)
  standard_work_days: 26, // Công chuẩn tháng
  personal_deduction: 15500000, // Giảm trừ bản thân 2026
  dependent_deduction: 6200000, // Giảm trừ mỗi người phụ thuộc 2026
  bhxh_bhyt_cap_multiplier: 20, // 20 x LCS = 46.800.000 đ
  bhtn_cap_multiplier: 20, // 20 x LTTV = 106.200.000 đ
  employee_bh_rates: { bhxh: 0.08, bhyt: 0.015, bhtn: 0.01 }, // Tổng 10.5%
  employer_bh_rates: { bhxh: 0.175, bhyt: 0.03, bhtn: 0.01 }, // Tổng 21.5%
  enable_union_fee: false, // TẮT mặc định — bật trong Cài đặt hệ thống khi công ty có Công đoàn cơ sở
  employer_union_rate: 0.02, // KPCĐ DN 2%
  employee_union_rate: 0.01, // Đoàn phí NLĐ 1%
  employee_union_cap_pct_lcs: 0.10, // Trần đoàn phí = 10% LCS (234.000 đ)
  extra_shift_unit_rate: 60000, // Đơn giá thông ca (đ/ca)
  flat_pit_threshold: 2000000,
  flat_pit_rate: 0.10,
  pit_brackets_2026: [
    { max: 10000000, rate: 0.05, quick_deduct: 0 },
    { max: 30000000, rate: 0.10, quick_deduct: 500000 },
    { max: 60000000, rate: 0.20, quick_deduct: 3500000 },
    { max: 100000000, rate: 0.30, quick_deduct: 9500000 },
    { max: Infinity, rate: 0.35, quick_deduct: 14500000 },
  ],
  station_volume_bonus_tiers: [
    { max_liters: 220000, rate_vnd_per_liter: 20 },
    { max_liters: 240000, rate_vnd_per_liter: 40 },
    { max_liters: 260000, rate_vnd_per_liter: 60 },
    { max_liters: null, rate_vnd_per_liter: 75 },
  ],
  station_bonus_overrides: {},
  bonus_lead_share_pct: 0.20, // CHT 20%
  bonus_staff_share_pct: 0.80, // NVBH 80%
  public_holidays_2026: [
    '2026-01-01',
    '2026-02-16',
    '2026-02-17',
    '2026-02-18',
    '2026-02-19',
    '2026-02-20',
    '2026-04-26',
    '2026-04-30',
    '2026-05-01',
    '2026-09-02',
    '2026-09-03',
  ],
};

export const resolvePayrollPolicy = (systemConfigOrPolicy = null) => {
  const custom =
    systemConfigOrPolicy?.extra_config?.payroll_policy ||
    systemConfigOrPolicy?.payroll_policy ||
    systemConfigOrPolicy?.payrollPolicy ||
    (systemConfigOrPolicy && 'base_statutory_salary' in systemConfigOrPolicy ? systemConfigOrPolicy : {}) ||
    {};

  return {
    ...DEFAULT_PAYROLL_POLICY_2026,
    ...custom,
    employee_bh_rates: {
      ...DEFAULT_PAYROLL_POLICY_2026.employee_bh_rates,
      ...(custom.employee_bh_rates || {}),
    },
    employer_bh_rates: {
      ...DEFAULT_PAYROLL_POLICY_2026.employer_bh_rates,
      ...(custom.employer_bh_rates || {}),
    },
    pit_brackets_2026:
      Array.isArray(custom.pit_brackets_2026) && custom.pit_brackets_2026.length > 0
        ? custom.pit_brackets_2026.map((b) => ({
            ...b,
            max: b.max === null || b.max === undefined ? Infinity : Number(b.max),
            rate: Number(b.rate || 0),
            quick_deduct: Number(b.quick_deduct || 0),
          }))
        : DEFAULT_PAYROLL_POLICY_2026.pit_brackets_2026,
    station_volume_bonus_tiers:
      Array.isArray(custom.station_volume_bonus_tiers) && custom.station_volume_bonus_tiers.length > 0
        ? custom.station_volume_bonus_tiers
        : DEFAULT_PAYROLL_POLICY_2026.station_volume_bonus_tiers,
    station_bonus_overrides: {
      ...DEFAULT_PAYROLL_POLICY_2026.station_bonus_overrides,
      ...(custom.station_bonus_overrides || {}),
    },
    public_holidays_2026:
      Array.isArray(custom.public_holidays_2026) && custom.public_holidays_2026.length > 0
        ? custom.public_holidays_2026
        : DEFAULT_PAYROLL_POLICY_2026.public_holidays_2026,
    enable_union_fee: Boolean(custom.enable_union_fee ?? DEFAULT_PAYROLL_POLICY_2026.enable_union_fee),
  };
};

export const getCalendarDaysInMonth = (periodMonth = '') => {
  const match = /^(\d{4})-(\d{2})$/.exec(String(periodMonth || '').trim());
  if (!match) return 30;
  const y = Number(match[1]);
  const m = Number(match[2]);
  if (m < 1 || m > 12) return 30;
  return new Date(y, m, 0).getDate();
};

export const roundToThousand = (value) => Math.round(Number(value || 0) / 1000) * 1000;

export const suggestEmployeeExpenseAccount = (employee = {}, station = null) => {
  const stationId = employee.station_id ?? station?.id ?? null;
  const rawAcc = String(employee.expense_account || '').trim().toUpperCase();
  if (!stationId) {
    return '6421';
  }
  const ownership = String(station?.ownership_type || employee.ownership_type || 'OWNED').toUpperCase();
  if (ownership === 'BCC') {
    return rawAcc === '632-BCC' ? '632-BCC' : '641-BCC';
  }
  if (rawAcc === '642' || rawAcc === '6421') return '6421';
  return '6411';
};

/**
 * Tính thuế TNCN 2026 theo biểu lũy tiến 5 bậc hoặc khấu trừ 10% vãng lai/thử việc.
 */
export const calculatePit2026 = (
  assessableIncome,
  { pitMethod = 'PROGRESSIVE', taxableIncome = 0, policy = DEFAULT_PAYROLL_POLICY_2026 } = {}
) => {
  const cfg = resolvePayrollPolicy(policy);
  const method = String(pitMethod || 'PROGRESSIVE').toUpperCase();

  if (method === 'FLAT_10') {
    const base = Math.max(0, Number(taxableIncome || 0));
    const threshold = Number(cfg.flat_pit_threshold ?? 2000000);
    const rate = Number(cfg.flat_pit_rate ?? 0.10);
    return base >= threshold ? Math.round(base * rate) : 0;
  }

  const tnct = Math.max(0, Number(assessableIncome || 0));
  if (tnct <= 0) return 0;

  for (const br of cfg.pit_brackets_2026) {
    if (tnct <= br.max) {
      return Math.max(0, Math.round(tnct * br.rate - br.quick_deduct));
    }
  }
  const last = cfg.pit_brackets_2026[cfg.pit_brackets_2026.length - 1];
  return Math.max(0, Math.round(tnct * last.rate - last.quick_deduct));
};

/**
 * Tính quỹ thưởng sản lượng theo bậc lít trạm xăng & phân chia 20% CHT / 80% NVBH.
 */
export const calculateStationVolumeBonus = ({
  stationId = null,
  stationCode = '',
  soldLiters = 0,
  employees = [],
  policy = DEFAULT_PAYROLL_POLICY_2026,
} = {}) => {
  const cfg = resolvePayrollPolicy(policy);
  const liters = Math.max(0, Number(soldLiters || 0));
  const tiers =
    (stationId && cfg.station_bonus_overrides?.[String(stationId)]) ||
    (stationCode && cfg.station_bonus_overrides?.[String(stationCode)]) ||
    cfg.station_volume_bonus_tiers;

  let rateVndPerLiter = 0;
  for (const tier of tiers) {
    const maxLiters = tier.max_liters === null || tier.max_liters === undefined ? Infinity : Number(tier.max_liters);
    if (liters < maxLiters) {
      rateVndPerLiter = Number(tier.rate_vnd_per_liter || 0);
      break;
    }
  }

  const totalFund = roundToThousand(liters * rateVndPerLiter);
  const eligible = (Array.isArray(employees) ? employees : []).filter(
    (e) => e && e.is_active !== false && String(e.employment_status || 'ACTIVE').toUpperCase() !== 'RESIGNED'
  );

  const leads = eligible.filter((e) => Boolean(e.is_station_bonus_lead));
  const staff = eligible.filter((e) => !e.is_station_bonus_lead);

  let perLeadBonus = 0;
  let perStaffBonus = 0;
  const employeeBonusMap = {};

  if (eligible.length > 0 && totalFund > 0) {
    if (leads.length > 0 && staff.length > 0) {
      const leadPool = roundToThousand(totalFund * Number(cfg.bonus_lead_share_pct ?? 0.20));
      const staffPool = Math.max(0, totalFund - leadPool);
      perLeadBonus = roundToThousand(leadPool / leads.length);
      perStaffBonus = roundToThousand(staffPool / staff.length);
    } else if (leads.length > 0) {
      perLeadBonus = roundToThousand(totalFund / leads.length);
    } else {
      perStaffBonus = roundToThousand(totalFund / staff.length);
    }

    leads.forEach((e) => {
      employeeBonusMap[String(e.id || e.employee_id || e.employee_code)] = perLeadBonus;
    });
    staff.forEach((e) => {
      employeeBonusMap[String(e.id || e.employee_id || e.employee_code)] = perStaffBonus;
    });
  }

  return {
    stationId,
    stationCode,
    soldLiters: liters,
    rateVndPerLiter,
    totalFund,
    leadCount: leads.length,
    staffCount: staff.length,
    perLeadBonus,
    perStaffBonus,
    employeeBonusMap,
  };
};

/**
 * Pure Engine tính lương 1 nhân sự theo chuẩn mẫu LƯƠNG 2026:
 * - Quy đổi công chuẩn theo calendar_days: official_paid_days = (actual_official_days / calendar_days) * standard_work_days
 * - Sửa lỗi 1 (BHXH động + trần 46.8tr / 106.2tr + KPCĐ bật/tắt theo enable_union_fee)
 * - Sửa lỗi 2 (TNCN 2026 tách phụ cấp miễn thuế + trừ đủ NPT 6.2tr/người + biểu 5 bậc)
 */
export const calculateEmployeePayroll2026 = ({
  employee = {},
  attendance = {},
  volumeBonus = 0,
  adjustments = {},
  periodMonth = '2026-09',
  station = null,
  policy = DEFAULT_PAYROLL_POLICY_2026,
} = {}) => {
  const cfg = resolvePayrollPolicy(policy);
  const standardDays = Number(attendance.standard_days ?? cfg.standard_work_days ?? 26);
  const calendarDays = Number(attendance.calendar_days ?? getCalendarDaysInMonth(periodMonth));

  const probationDays = Math.max(0, Number(attendance.probation_work_days ?? 0));
  const officialActualDays = Math.max(0, Number(attendance.official_work_days ?? attendance.actual_work_units ?? 0));
  const holidayDays = Math.max(0, Number(attendance.holiday_days ?? 0));
  const paidLeaveDays = Math.max(0, Number(attendance.paid_leave_days ?? 0));
  const unpaidLeaveDays = Math.max(0, Number(attendance.unpaid_leave_days ?? 0));
  const regimeLeaveDays = Math.max(0, Number(attendance.regime_leave_days ?? 0));
  const overtimeHours = Math.max(0, Number(attendance.overtime_hours ?? 0));
  const extraShiftCount = Math.max(0, Number(attendance.extra_shift_count ?? 0));

  // Công chính thức hưởng lương (bao gồm công làm thực tế + phép năm + nghỉ chế độ hưởng lương)
  const officialTotalDays = officialActualDays + paidLeaveDays + regimeLeaveDays;
  const officialPaidDays = calendarDays > 0 ? (officialTotalDays / calendarDays) * standardDays : officialTotalDays;
  const actualWorkUnits = Number((probationDays + officialTotalDays).toFixed(2));

  const probationSalary = Math.max(0, Number(employee.probation_salary ?? 0));
  const baseSalary = Math.max(0, Number(employee.base_salary ?? 0));
  const responsibilitySalary = Math.max(0, Number(employee.responsibility_salary ?? 0));

  const workdaySalary = Math.round(
    (standardDays > 0 ? (probationDays / standardDays) * probationSalary : 0) +
      (standardDays > 0 ? (officialPaidDays / standardDays) * (baseSalary + responsibilitySalary) : 0) +
      (calendarDays > 0 ? (baseSalary / calendarDays) * holidayDays : 0)
  );

  // 4 khoản phụ cấp: 3 khoản tính tỷ lệ ngày công thực tế / calendar_days, thâm niên nguyên tháng
  const allowanceRatio = calendarDays > 0 ? Math.min(1.5, (probationDays + officialTotalDays) / calendarDays) : 1;
  const rawHazard = Math.max(0, Number(employee.hazard_allowance ?? 0));
  const rawMeal = Math.max(0, Number(employee.meal_allowance ?? 0));
  const rawFuelPhone = Math.max(0, Number(employee.fuel_phone_allowance ?? 0));
  const seniorityAllowance = Math.max(0, Math.round(Number(employee.seniority_allowance ?? 0)));

  const hazardAllowance = Math.round(rawHazard * allowanceRatio);
  const mealAllowance = Math.round(rawMeal * allowanceRatio);
  const fuelPhoneAllowance = Math.round(rawFuelPhone * allowanceRatio);
  const allowanceAmount = hazardAllowance + mealAllowance + fuelPhoneAllowance + seniorityAllowance;

  const volBonus = Math.max(0, Math.round(Number(volumeBonus ?? adjustments.volume_bonus ?? 0)));
  const shiftDiffAdj = Math.round(Number(adjustments.shift_diff_adj ?? 0));
  const unpaidLeaveDeduction = Math.max(0, Math.round(Number(adjustments.unpaid_leave_deduction ?? 0)));
  const extraShiftAllowance =
    adjustments.extra_shift_allowance !== undefined
      ? Math.max(0, Math.round(Number(adjustments.extra_shift_allowance || 0)))
      : Math.round(extraShiftCount * Number(cfg.extra_shift_unit_rate ?? 60000));
  const otherAdjustment = Math.round(Number(adjustments.other_adjustment ?? 0));
  const bonusCommission = Math.max(0, Math.round(Number(adjustments.bonus_commission ?? 0)));
  const deductionPenalty = Math.max(0, Math.round(Number(adjustments.deduction_penalty ?? 0)));

  const grossSalary = Math.max(
    0,
    Math.round(
      workdaySalary +
        allowanceAmount +
        volBonus +
        shiftDiffAdj -
        unpaidLeaveDeduction +
        extraShiftAllowance +
        otherAdjustment +
        bonusCommission -
        deductionPenalty
    )
  );

  // SỬA LỖI 1: BHXH động theo loại hợp đồng + trần 46.8tr (BHXH/BHYT) & 106.2tr (BHTN) + KPCĐ bật/tắt
  const contractType = String(employee.contract_type || 'HĐLĐ').trim().toUpperCase();
  const explicitInsSalary =
    employee.insurance_salary !== undefined && employee.insurance_salary !== null && employee.insurance_salary !== ''
      ? Math.max(0, Number(employee.insurance_salary))
      : null;

  const isInsuredContract = contractType === 'HĐLĐ' || contractType === 'HDLD';
  const insuranceSalary =
    explicitInsSalary !== null
      ? explicitInsSalary
      : isInsuredContract
        ? Math.max(0, baseSalary + rawHazard)
        : 0;

  const bhxhBhytCap = Number(cfg.base_statutory_salary) * Number(cfg.bhxh_bhyt_cap_multiplier);
  const bhtnCap = Number(cfg.regional_min_wage) * Number(cfg.bhtn_cap_multiplier);
  const insBaseBhxhBhyt = Math.min(insuranceSalary, bhxhBhytCap);
  const insBaseBhtn = Math.min(insuranceSalary, bhtnCap);

  const employeeBhxhBhytBhtn = Math.round(
    insBaseBhxhBhyt * (Number(cfg.employee_bh_rates.bhxh) + Number(cfg.employee_bh_rates.bhyt)) +
      insBaseBhtn * Number(cfg.employee_bh_rates.bhtn)
  );
  const employerBhxhBhytBhtn = Math.round(
    insBaseBhxhBhyt * (Number(cfg.employer_bh_rates.bhxh) + Number(cfg.employer_bh_rates.bhyt)) +
      insBaseBhtn * Number(cfg.employer_bh_rates.bhtn)
  );

  const unionEnabled = Boolean(cfg.enable_union_fee);
  const unionCap = Math.round(Number(cfg.base_statutory_salary) * Number(cfg.employee_union_cap_pct_lcs));
  const employerUnionFee =
    unionEnabled && insuranceSalary > 0 ? Math.round(insBaseBhxhBhyt * Number(cfg.employer_union_rate)) : 0;
  const employeeUnionFee =
    unionEnabled && insuranceSalary > 0
      ? Math.min(unionCap, Math.round(insBaseBhxhBhyt * Number(cfg.employee_union_rate)))
      : 0;

  // SỬA LỖI 2: Thuế TNCN 2026 miễn phụ cấp ăn ca/độc hại/xăng ĐT theo định mức + trừ đủ NPT 6.2tr
  const pitMethod = String(employee.pit_method || (isInsuredContract ? 'PROGRESSIVE' : 'FLAT_10')).toUpperCase();
  const taxExemptAllowances = mealAllowance + hazardAllowance + fuelPhoneAllowance;
  const taxableIncome = Math.max(0, grossSalary - taxExemptAllowances);

  const dependentsCount = Math.max(0, Math.floor(Number(employee.dependents_count ?? 0)));
  const personalDeduction = pitMethod === 'PROGRESSIVE' ? Number(cfg.personal_deduction) : 0;
  const dependentDeduction = pitMethod === 'PROGRESSIVE' ? dependentsCount * Number(cfg.dependent_deduction) : 0;

  const assessableIncome =
    pitMethod === 'PROGRESSIVE'
      ? Math.max(0, taxableIncome - employeeBhxhBhytBhtn - personalDeduction - dependentDeduction)
      : taxableIncome;

  const pitTax = calculatePit2026(assessableIncome, {
    pitMethod,
    taxableIncome,
    policy: cfg,
  });

  // Thực lĩnh làm tròn nghìn & Số tiền chuyển khoản ngân hàng
  const rawNet = Math.max(0, grossSalary - employeeBhxhBhytBhtn - employeeUnionFee - pitTax);
  const netSalary = roundToThousand(rawNet);
  const salaryAdvanceDeducted = Math.max(0, Math.round(Number(adjustments.salary_advance_deducted ?? 0)));
  const cashOrHoldAmount = Math.max(0, Math.round(Number(adjustments.cash_or_hold_amount ?? 0)));
  const netBankTransfer = Math.max(0, netSalary - salaryAdvanceDeducted - cashOrHoldAmount);

  const expenseAccount = suggestEmployeeExpenseAccount(employee, station);

  return {
    employee_id: employee.id || employee.employee_id || null,
    station_id: employee.station_id ?? station?.id ?? null,
    period_month: periodMonth,
    expense_account: expenseAccount,
    standard_days: standardDays,
    calendar_days: calendarDays,
    probation_work_days: probationDays,
    official_work_days: officialActualDays,
    official_paid_days: Number(officialPaidDays.toFixed(4)),
    holiday_days: holidayDays,
    paid_leave_days: paidLeaveDays,
    unpaid_leave_days: unpaidLeaveDays,
    regime_leave_days: regimeLeaveDays,
    annual_leave_remaining: Number(attendance.annual_leave_remaining ?? employee.annual_leave_balance ?? 0),
    actual_work_units: actualWorkUnits,
    overtime_hours: overtimeHours,
    probation_salary: probationSalary,
    base_salary: baseSalary,
    responsibility_salary: responsibilitySalary,
    workday_salary: workdaySalary,
    hazard_allowance: hazardAllowance,
    meal_allowance: mealAllowance,
    fuel_phone_allowance: fuelPhoneAllowance,
    seniority_allowance: seniorityAllowance,
    allowance_amount: allowanceAmount,
    volume_bonus: volBonus,
    shift_diff_adj: shiftDiffAdj,
    unpaid_leave_deduction: unpaidLeaveDeduction,
    extra_shift_allowance: extraShiftAllowance,
    other_adjustment: otherAdjustment,
    bonus_commission: bonusCommission,
    deduction_penalty: deductionPenalty,
    gross_salary: grossSalary,
    insurance_salary: insuranceSalary,
    employer_bhxh_bhyt_bhtn: employerBhxhBhytBhtn,
    employee_bhxh_bhyt_bhtn: employeeBhxhBhytBhtn,
    employer_union_fee: employerUnionFee,
    employee_union_fee: employeeUnionFee,
    taxable_income: taxableIncome,
    personal_deduction: personalDeduction,
    dependent_deduction: dependentDeduction,
    dependents_count: dependentsCount,
    assessable_income: assessableIncome,
    pit_tax: pitTax,
    net_salary: netSalary,
    salary_advance_deducted: salaryAdvanceDeducted,
    cash_or_hold_amount: cashOrHoldAmount,
    net_bank_transfer: netBankTransfer,
  };
};

// =============================================================================
// 2. SUPABASE CRUD & RPC (HỢP NHẤT TOÀN BỘ hrService.js + ĐỢT 3C)
// =============================================================================

export const fetchEmployeesBasic = async ({
  stationId = 'ALL',
  page = 1,
  pageSize = 200,
  localEmployees = [],
} = {}) => {
  const { page: safePage, pageSize: safeSize, from, to } = getPaginationRange(page, pageSize);

  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    const filtered = (localEmployees || []).filter(
      (e) => stationId === 'ALL' || !stationId || String(e.station_id) === String(stationId)
    );
    return buildServiceResponse({
      data: filtered.slice(from, to + 1),
      page: safePage,
      pageSize: safeSize,
      totalCount: filtered.length,
    });
  }

  try {
    let query = supabase
      .from('employees_basic')
      .select(
        'id, company_id, station_id, employee_code, full_name, job_title, department, role_code, work_email, work_phone, date_of_birth, gender, hire_date, resigned_date, employment_status, contract_type, probation_from, probation_to, official_contract_date, pit_method, annual_leave_balance, is_station_bonus_lead, expense_account, user_profile_id, is_payroll, is_active, version',
        { count: 'exact' }
      )
      .order('employee_code', { ascending: true })
      .range(from, to);

    if (stationId && stationId !== 'ALL') query = query.eq('station_id', stationId);

    const { data, count, error } = await query;
    if (error) return buildServiceResponse({ page: safePage, pageSize: safeSize, error });
    return buildServiceResponse({ data: data || [], page: safePage, pageSize: safeSize, totalCount: count || 0 });
  } catch (err) {
    return buildServiceResponse({ page: safePage, pageSize: safeSize, error: err });
  }
};

/**
 * Tải danh bạ nhân sự đầy đủ (kết hợp employees_sensitive CHỈ khi DIRECTOR/ACCOUNTANT yêu cầu).
 */
export const fetchEmployeesDirectory = async ({
  companyId = null,
  stationId = 'ALL',
  includeSensitive = false,
  actorRole = '',
} = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: [], error: null, mode: 'local' };
  }

  const basicRes = await fetchEmployeesBasic({ stationId, page: 1, pageSize: 200 });
  if (basicRes.error) return { data: [], error: basicRes.error, mode: 'supabase' };
  const basicRows = basicRes.data || [];

  const canReadSensitive = includeSensitive && SENSITIVE_HR_ROLES.has(String(actorRole || '').toUpperCase());
  if (!canReadSensitive || basicRows.length === 0) {
    return { data: basicRows, error: null, mode: 'supabase' };
  }

  try {
    let sensQuery = supabase
      .from('employees_sensitive')
      .select(
        'id, employee_id, cccd_no, cccd_issued_date, cccd_issued_place, personal_tax_code, bank_name, bank_branch, bank_account_no, probation_salary, base_salary, responsibility_salary, hazard_allowance, meal_allowance, fuel_phone_allowance, seniority_allowance, allowance_total, insurance_salary, commission_per_liter, bhxh_no, dependents_count, personal_phone, home_address, version'
      );
    if (companyId) sensQuery = sensQuery.eq('company_id', companyId);

    const { data: sensRows, error: sensErr } = await sensQuery;
    if (sensErr) {
      // Fail-open về basic nếu thiếu AAL2 thay vì crash màn hình
      return { data: basicRows, sensitiveError: sensErr.message, error: null, mode: 'supabase' };
    }

    const sensMap = new Map((sensRows || []).map((r) => [String(r.employee_id), r]));
    const merged = basicRows.map((b) => {
      const s = sensMap.get(String(b.id)) || {};
      return {
        ...b,
        emp_code: b.employee_code,
        email: b.work_email,
        phone: b.work_phone,
        role_name: b.job_title,
        probation_salary: Number(s.probation_salary || 0),
        base_salary: Number(s.base_salary || 0),
        responsibility_salary: Number(s.responsibility_salary || 0),
        hazard_allowance: Number(s.hazard_allowance || 0),
        meal_allowance: Number(s.meal_allowance || 0),
        fuel_phone_allowance: Number(s.fuel_phone_allowance || 0),
        seniority_allowance: Number(s.seniority_allowance || 0),
        allowance_total: Number(s.allowance_total || 0),
        insurance_salary: Number(s.insurance_salary || 0),
        commission_per_liter: Number(s.commission_per_liter || 0),
        dependents_count: Number(s.dependents_count || 0),
        bank_name: s.bank_name || '',
        bank_branch: s.bank_branch || '',
        bank_account_no: s.bank_account_no || '',
        bank_info: s.bank_name && s.bank_account_no ? `${s.bank_name} - ${s.bank_account_no}` : (s.bank_account_no || ''),
        cccd_no: s.cccd_no || '',
        personal_tax_code: s.personal_tax_code || '',
        bhxh_no: s.bhxh_no || '',
        has_sensitive: Boolean(s.id),
      };
    });

    return { data: merged, error: null, mode: 'supabase' };
  } catch (err) {
    return { data: basicRows, error: err?.message || 'Lỗi tải employees_sensitive', mode: 'supabase' };
  }
};

/**
 * Tạo/cập nhật nhân sự tách 2 bảng employees_basic + employees_sensitive (chống xóa cứng, hỗ trợ RESIGNED).
 */
export const upsertEmployeeBasicAndSensitive = async ({ companyId, employee = {}, sensitive = null }) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { ...employee, ...(sensitive || {}) }, error: null, mode: 'local' };
  }
  if (!companyId) return { data: null, error: 'Thiếu company_id.', mode: 'supabase' };

  try {
    const basicPayload = {
      ...(employee.id ? { id: employee.id } : {}),
      company_id: companyId,
      station_id: employee.station_id || null,
      employee_code: String(employee.employee_code || employee.emp_code || '').trim(),
      full_name: String(employee.full_name || '').trim(),
      job_title: employee.job_title || employee.role_name || null,
      department: employee.department || null,
      role_code: String(employee.role_code || 'SALES').toUpperCase(),
      work_email: employee.work_email || employee.email || null,
      work_phone: employee.work_phone || employee.phone || null,
      date_of_birth: employee.date_of_birth || null,
      gender: employee.gender || null,
      hire_date: employee.hire_date || null,
      resigned_date: employee.resigned_date || null,
      employment_status: employee.employment_status || (employee.is_active === false ? 'RESIGNED' : 'ACTIVE'),
      contract_type: employee.contract_type || 'HĐLĐ',
      probation_from: employee.probation_from || null,
      probation_to: employee.probation_to || null,
      official_contract_date: employee.official_contract_date || null,
      pit_method: employee.pit_method || 'PROGRESSIVE',
      annual_leave_balance: Number(employee.annual_leave_balance || 0),
      is_station_bonus_lead: Boolean(employee.is_station_bonus_lead),
      expense_account: employee.expense_account || (employee.station_id ? '6411' : '6421'),
      user_profile_id: employee.user_profile_id || null,
      is_payroll: employee.is_payroll !== false,
      is_active: employee.employment_status === 'RESIGNED' ? false : employee.is_active !== false,
    };

    const { data: savedBasic, error: basicErr } = await supabase
      .from('employees_basic')
      .upsert(basicPayload, { onConflict: employee.id ? 'id' : 'company_id,employee_code' })
      .select()
      .single();

    if (basicErr) return { data: null, error: basicErr.message, mode: 'supabase' };

    let savedSens = null;
    if (sensitive && typeof sensitive === 'object') {
      const sensPayload = {
        company_id: companyId,
        station_id: savedBasic.station_id || null,
        employee_id: savedBasic.id,
        cccd_no: sensitive.cccd_no ?? null,
        cccd_issued_date: sensitive.cccd_issued_date || null,
        cccd_issued_place: sensitive.cccd_issued_place ?? null,
        personal_tax_code: sensitive.personal_tax_code ?? null,
        bank_name: sensitive.bank_name ?? null,
        bank_branch: sensitive.bank_branch ?? null,
        bank_account_no: sensitive.bank_account_no ?? null,
        probation_salary: Math.max(0, Number(sensitive.probation_salary || 0)),
        base_salary: Math.max(0, Number(sensitive.base_salary || 0)),
        responsibility_salary: Math.max(0, Number(sensitive.responsibility_salary || 0)),
        hazard_allowance: Math.max(0, Number(sensitive.hazard_allowance || 0)),
        meal_allowance: Math.max(0, Number(sensitive.meal_allowance || 0)),
        fuel_phone_allowance: Math.max(0, Number(sensitive.fuel_phone_allowance || 0)),
        seniority_allowance: Math.max(0, Number(sensitive.seniority_allowance || 0)),
        allowance_total: Math.max(
          0,
          Number(
            sensitive.allowance_total ??
              (Number(sensitive.hazard_allowance || 0) +
                Number(sensitive.meal_allowance || 0) +
                Number(sensitive.fuel_phone_allowance || 0) +
                Number(sensitive.seniority_allowance || 0))
          )
        ),
        insurance_salary: Math.max(0, Number(sensitive.insurance_salary || 0)),
        commission_per_liter: Math.max(0, Number(sensitive.commission_per_liter || 0)),
        bhxh_no: sensitive.bhxh_no ?? null,
        dependents_count: Math.max(0, Math.floor(Number(sensitive.dependents_count || 0))),
        personal_phone: sensitive.personal_phone ?? null,
        home_address: sensitive.home_address ?? null,
      };
      const { data: sData, error: sErr } = await supabase
        .from('employees_sensitive')
        .upsert(sensPayload, { onConflict: 'employee_id' })
        .select()
        .single();
      if (sErr) {
        return { data: savedBasic, error: `Lưu hồ sơ cơ bản thành công nhưng lỗi lưu PII: ${sErr.message}`, mode: 'supabase' };
      }
      savedSens = sData;
    }

    invalidateCachePrefix('hr:');
    return { data: { ...savedBasic, ...(savedSens || {}), id: savedBasic.id }, error: null, mode: 'supabase' };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi lưu hồ sơ nhân sự', mode: 'supabase' };
  }
};

export const addStaffMemberRpc = async (payload) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: payload, error: null, mode: 'local' };
  }
  const { data, error } = await supabase.rpc('add_staff_member_rpc', { p_payload: payload });
  if (!error) invalidateCachePrefix('hr:');
  return { data, error: error ? error.message : null, mode: 'supabase' };
};

export const updateStaffStatusRpc = async ({
  userId,
  status = null,
  roleCode = null,
  allowedStationIds = null,
}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { userId, status, roleCode, allowedStationIds }, error: null, mode: 'local' };
  }
  const { data, error } = await supabase.rpc('update_staff_status_rpc', {
    p_user_id: userId,
    p_status: status,
    p_role_code: roleCode,
    p_allowed_station_ids: allowedStationIds,
  });
  if (!error) invalidateCachePrefix('hr:');
  return { data, error: error ? error.message : null, mode: 'supabase' };
};

export const fetchEmployeeSensitive = async ({ employeeId, actorRole }) => {
  if (!SENSITIVE_HR_ROLES.has(String(actorRole || '').toUpperCase())) {
    return buildServiceResponse({ error: 'Không có quyền truy cập thông tin định danh cá nhân (PII).' });
  }
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return buildServiceResponse({ data: null, error: null });
  }
  try {
    const { data, error } = await supabase.rpc('reveal_sensitive_field_rpc', {
      p_employee_id: employeeId,
      p_field_name: 'ALL',
    });
    if (error) return buildServiceResponse({ error });
    return buildServiceResponse({
      data: data?.data || null,
      page: 1,
      pageSize: 1,
      totalCount: data?.data ? 1 : 0,
    });
  } catch (err) {
    return buildServiceResponse({ error: err });
  }
};

export const revealSensitiveFieldWithAudit = async ({
  actor,
  employeeId,
  employeeName,
  fieldName,
  onAuditRecord,
}) => {
  const actorRole = String(actor?.role_code || actor?.role || '').toUpperCase();
  if (!SENSITIVE_HR_ROLES.has(actorRole)) {
    return { allowed: false, error: 'Chỉ Giám đốc hoặc Kế toán trưởng mới được phép giải mã PII.' };
  }

  if (isSupabaseMode() && isSupabaseConfigured && supabase) {
    try {
      const { data, error } = await supabase.rpc('reveal_sensitive_field_rpc', {
        p_employee_id: employeeId,
        p_field_name: fieldName || 'ALL',
      });
      if (error || !data?.success) {
        return {
          allowed: false,
          auditOk: false,
          error: error?.message || 'Không thể giải mã PII hoặc ghi Audit Log trên máy chủ.',
        };
      }
      if (typeof onAuditRecord === 'function') {
        onAuditRecord({
          id: `audit_pii_${Date.now()}`,
          type: 'REVEAL_PII_FIELD',
          actorName: actor?.name || actor?.full_name,
          actorRole,
          targetId: employeeId,
          fieldName,
          timestamp: new Date().toISOString(),
        });
      }
      return {
        allowed: true,
        auditOk: true,
        value: data?.value ?? null,
        data: data?.data ?? null,
        error: null,
      };
    } catch (err) {
      return {
        allowed: false,
        auditOk: false,
        error: err?.message || 'Lỗi kết nối RPC giải mã PII.',
      };
    }
  }

  const auditRes = await writeAuditLog({
    companyId: actor?.company_id || null,
    stationId: actor?.station_id || null,
    actorId: actor?.id || null,
    actorName: actor?.name || actor?.full_name || 'Unknown',
    actorRole,
    actionType: 'REVEAL_PII_FIELD',
    targetTable: 'employees_sensitive',
    targetId: employeeId,
    metadata: {
      employee_name: employeeName || '',
      field_name: fieldName,
    },
  });

  if (!auditRes?.ok) {
    return {
      allowed: false,
      auditOk: false,
      error: auditRes?.error || 'Ghi Audit Log giải mã PII thất bại — từ chối mở khóa dữ liệu nhạy cảm.',
    };
  }

  if (typeof onAuditRecord === 'function') {
    onAuditRecord({
      id: `audit_pii_${Date.now()}`,
      type: 'REVEAL_PII_FIELD',
      actorName: actor?.name || actor?.full_name,
      actorRole: actor?.role,
      targetId: employeeId,
      fieldName,
      timestamp: new Date().toISOString(),
    });
  }

  return { allowed: true, auditOk: true, error: null };
};

// =============================================================================
// 3. CHẤM CÔNG (attendance_records) & BẢNG LƯƠNG (payroll_records)
// =============================================================================

export const mapAttendanceRowsToMonthMatrix = (rows = [], employees = []) => {
  const empCodeById = new Map(
    (employees || []).map((e) => [String(e.id), e.employee_code || e.emp_code || String(e.id)])
  );
  const records = {};
  let allApproved = rows.length > 0;
  let lastApprovedAt = '';
  let lastUnlockReason = '';

  (rows || []).forEach((row) => {
    const empKey = empCodeById.get(String(row.employee_id)) || String(row.employee_id);
    const dayNum = Number(String(row.work_date || '').split('-')[2] || 0);
    if (!dayNum) return;
    if (!records[empKey]) records[empKey] = {};
    records[empKey][dayNum] = {
      id: row.id,
      employee_id: row.employee_id,
      code: row.shift_code || '1',
      workUnits: Number(row.work_units ?? 1),
      otHours: Number(row.overtime_hours ?? 0),
      extraShiftCount: Number(row.extra_shift_count ?? 0),
      holidayDays: Number(row.holiday_days ?? 0),
      lateMinutes: Number(row.late_minutes ?? 0),
      leaveType: row.leave_type || 'NONE',
      note: row.note || '',
      status: row.status || 'DRAFT',
    };
    if (row.status !== 'APPROVED') allApproved = false;
    if (row.approved_at && row.approved_at > lastApprovedAt) lastApprovedAt = row.approved_at;
    if (row.unlock_reason) lastUnlockReason = row.unlock_reason;
  });

  return {
    status: allApproved ? 'POSTED' : 'DRAFT',
    lockedAt: lastApprovedAt,
    last_unlock_reason: lastUnlockReason,
    records,
    rows,
  };
};

export const fetchAttendanceByMonth = async ({ companyId, periodMonth, stationId = null, employees = [] } = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId || !periodMonth) {
    return { data: [], matrix: { status: 'DRAFT', records: {}, rows: [] }, error: null, mode: 'local' };
  }
  try {
    let q = supabase
      .from('attendance_records')
      .select(
        'id, company_id, employee_id, station_id, work_date, period_month, shift_code, work_units, overtime_hours, extra_shift_count, holiday_days, late_minutes, leave_type, note, status, approved_by, approved_at, unlock_reason, version'
      )
      .eq('company_id', companyId)
      .eq('period_month', periodMonth)
      .order('work_date', { ascending: true });

    if (stationId && stationId !== 'ALL') q = q.eq('station_id', stationId);

    const { data, error } = await q;
    if (error) return { data: [], matrix: { status: 'DRAFT', records: {}, rows: [] }, error: error.message, mode: 'supabase' };
    const rows = data || [];
    return {
      data: rows,
      matrix: mapAttendanceRowsToMonthMatrix(rows, employees),
      error: null,
      mode: 'supabase',
    };
  } catch (err) {
    return { data: [], matrix: { status: 'DRAFT', records: {}, rows: [] }, error: err?.message || 'Lỗi tải chấm công', mode: 'supabase' };
  }
};

export const saveAttendanceBatchRemote = async ({ periodMonth, rows = [] }) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { success: true, upserted_count: rows.length }, error: null, mode: 'local' };
  }
  try {
    const { data, error } = await supabase.rpc('upsert_attendance_batch_rpc', {
      p_period_month: periodMonth,
      p_rows: rows,
    });
    if (error) return { data: null, error: error.message, mode: 'supabase' };
    return { data, error: null, mode: 'supabase' };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi lưu chấm công', mode: 'supabase' };
  }
};

export const lockAttendanceMonthRemote = async ({ periodMonth, stationId = null }) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { success: true }, error: null, mode: 'local' };
  }
  try {
    const { data, error } = await supabase.rpc('lock_attendance_month_rpc', {
      p_period_month: periodMonth,
      p_station_id: stationId || null,
    });
    if (error) return { data: null, error: error.message, mode: 'supabase' };
    return { data, error: null, mode: 'supabase' };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi chốt bảng công', mode: 'supabase' };
  }
};

export const unlockAttendanceMonthRemote = async ({ periodMonth, reason, stationId = null }) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: { success: true }, error: null, mode: 'local' };
  }
  try {
    const { data, error } = await supabase.rpc('unlock_attendance_month_rpc', {
      p_period_month: periodMonth,
      p_reason: reason,
      p_station_id: stationId || null,
    });
    if (error) return { data: null, error: error.message, mode: 'supabase' };
    return { data, error: null, mode: 'supabase' };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi mở khóa bảng công', mode: 'supabase' };
  }
};

export const fetchPayrollByMonth = async ({ companyId, periodMonth } = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId || !periodMonth) {
    return { data: [], error: null, mode: 'local' };
  }
  try {
    const { data, error } = await supabase
      .from('payroll_records')
      .select(
        'id, company_id, employee_id, station_id, period_month, expense_account, standard_days, calendar_days, probation_work_days, official_work_days, holiday_days, paid_leave_days, unpaid_leave_days, regime_leave_days, annual_leave_remaining, actual_work_units, overtime_hours, probation_salary, base_salary, responsibility_salary, workday_salary, hazard_allowance, meal_allowance, fuel_phone_allowance, seniority_allowance, allowance_amount, volume_bonus, shift_diff_adj, unpaid_leave_deduction, extra_shift_allowance, other_adjustment, bonus_commission, deduction_penalty, gross_salary, insurance_salary, employer_bhxh_bhyt_bhtn, employee_bhxh_bhyt_bhtn, employer_union_fee, employee_union_fee, taxable_income, personal_deduction, dependent_deduction, dependents_count, assessable_income, pit_tax, net_salary, salary_advance_deducted, cash_or_hold_amount, net_bank_transfer, status, voucher_id, ledger_posted_at, paid_voucher_id, paid_at, note, version'
      )
      .eq('company_id', companyId)
      .eq('period_month', periodMonth)
      .order('created_at', { ascending: true });

    if (error) return { data: [], error: error.message, mode: 'supabase' };
    return { data: data || [], error: null, mode: 'supabase' };
  } catch (err) {
    return { data: [], error: err?.message || 'Lỗi tải bảng lương', mode: 'supabase' };
  }
};

export const upsertPayrollBatchRemote = async ({ companyId, periodMonth, records = [] }) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: records, error: null, mode: 'local' };
  }
  if (!companyId || !periodMonth) return { data: null, error: 'Thiếu company_id hoặc period_month.', mode: 'supabase' };

  try {
    const payload = (records || []).map((r) => ({
      company_id: companyId,
      employee_id: r.employee_id,
      station_id: r.station_id || null,
      period_month: periodMonth,
      expense_account: r.expense_account || (r.station_id ? '6411' : '6421'),
      standard_days: Number(r.standard_days ?? 26),
      calendar_days: Number(r.calendar_days ?? getCalendarDaysInMonth(periodMonth)),
      probation_work_days: Number(r.probation_work_days ?? 0),
      official_work_days: Number(r.official_work_days ?? 0),
      holiday_days: Number(r.holiday_days ?? 0),
      paid_leave_days: Number(r.paid_leave_days ?? 0),
      unpaid_leave_days: Number(r.unpaid_leave_days ?? 0),
      regime_leave_days: Number(r.regime_leave_days ?? 0),
      annual_leave_remaining: Number(r.annual_leave_remaining ?? 0),
      actual_work_units: Number(r.actual_work_units ?? 0),
      overtime_hours: Number(r.overtime_hours ?? 0),
      probation_salary: Number(r.probation_salary ?? 0),
      base_salary: Number(r.base_salary ?? 0),
      responsibility_salary: Number(r.responsibility_salary ?? 0),
      workday_salary: Number(r.workday_salary ?? 0),
      hazard_allowance: Number(r.hazard_allowance ?? 0),
      meal_allowance: Number(r.meal_allowance ?? 0),
      fuel_phone_allowance: Number(r.fuel_phone_allowance ?? 0),
      seniority_allowance: Number(r.seniority_allowance ?? 0),
      allowance_amount: Number(r.allowance_amount ?? 0),
      volume_bonus: Number(r.volume_bonus ?? 0),
      shift_diff_adj: Number(r.shift_diff_adj ?? 0),
      unpaid_leave_deduction: Number(r.unpaid_leave_deduction ?? 0),
      extra_shift_allowance: Number(r.extra_shift_allowance ?? 0),
      other_adjustment: Number(r.other_adjustment ?? 0),
      bonus_commission: Number(r.bonus_commission ?? 0),
      deduction_penalty: Number(r.deduction_penalty ?? 0),
      gross_salary: Number(r.gross_salary ?? 0),
      insurance_salary: Number(r.insurance_salary ?? 0),
      employer_bhxh_bhyt_bhtn: Number(r.employer_bhxh_bhyt_bhtn ?? 0),
      employee_bhxh_bhyt_bhtn: Number(r.employee_bhxh_bhyt_bhtn ?? 0),
      employer_union_fee: Number(r.employer_union_fee ?? 0),
      employee_union_fee: Number(r.employee_union_fee ?? 0),
      taxable_income: Number(r.taxable_income ?? 0),
      personal_deduction: Number(r.personal_deduction ?? 15500000),
      dependent_deduction: Number(r.dependent_deduction ?? 0),
      dependents_count: Math.max(0, Math.floor(Number(r.dependents_count ?? 0))),
      assessable_income: Number(r.assessable_income ?? 0),
      pit_tax: Number(r.pit_tax ?? 0),
      net_salary: Number(r.net_salary ?? 0),
      salary_advance_deducted: Number(r.salary_advance_deducted ?? 0),
      cash_or_hold_amount: Number(r.cash_or_hold_amount ?? 0),
      net_bank_transfer: Number(r.net_bank_transfer ?? 0),
      status: r.status === 'CONFIRMED' ? 'CONFIRMED' : 'DRAFT',
      note: r.note || null,
    }));

    const { data, error } = await supabase
      .from('payroll_records')
      .upsert(payload, { onConflict: 'company_id,employee_id,period_month' })
      .select();

    if (error) return { data: null, error: error.message, mode: 'supabase' };
    return { data: data || [], error: null, mode: 'supabase' };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi lưu bảng lương', mode: 'supabase' };
  }
};

export const postPayrollToLedgerRpc = async ({ periodMonth, idempotencyKey = null } = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: null, error: null, mode: 'local' };
  }
  try {
    const { data, error } = await supabase.rpc('post_payroll_to_ledger_rpc', {
      p_period_month: periodMonth,
      p_idempotency_key: idempotencyKey || `payroll:${periodMonth}:${Date.now()}`,
    });
    if (error) return { data: null, error: error.message, mode: 'supabase' };
    return { data, error: null, mode: 'supabase' };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi hạch toán bảng lương TT99', mode: 'supabase' };
  }
};

// =============================================================================
// 4. FACTORY ỦY QUYỀN MỎNG CHO DataContext.jsx (0 TDZ, HỖ TRỢ CẢ SUPABASE & LOCAL)
// =============================================================================

export const createHrPayrollActions = (getCtx) => {
  const addStaffMember = async (payload) => {
    const { userProfile, stations, setStaffList, logAuditEvent, refreshAdminComplianceBundle } = getCtx();
    const check = validateStaffPayload(payload, userProfile, stations);
    if (!check.ok) return { success: false, error: check.error };
    const newMember = check.record;

    if (isSupabaseMode() && userProfile?.company_id) {
      const res = await upsertEmployeeBasicAndSensitive({
        companyId: userProfile.company_id,
        employee: {
          ...newMember,
          employee_code: newMember.employee_code || newMember.emp_code || `NV-${Date.now().toString().slice(-4)}`,
          work_email: newMember.email,
          work_phone: newMember.phone,
        },
        sensitive: payload?.sensitive || {
          base_salary: payload?.base_salary || 0,
          insurance_salary: payload?.insurance_salary || 0,
          dependents_count: payload?.dependents_count || 0,
          cccd_no: payload?.cccd_no || null,
          personal_tax_code: payload?.personal_tax_code || null,
          bank_name: payload?.bank_name || null,
          bank_account_no: payload?.bank_account_no || null,
        },
      });
      if (res.error) return { success: false, error: res.error };
      if (typeof refreshAdminComplianceBundle === 'function') {
        await refreshAdminComplianceBundle({ silent: true });
      }
      logAuditEvent?.({
        action: 'CREATE_STAFF_MEMBER',
        action_name: `Thêm nhân sự ${newMember.full_name}`,
        module: 'UsersManagement',
        target_id: res.data?.id || newMember.id,
        target_name: newMember.email || newMember.full_name,
      });
      return { success: true, staff: res.data || newMember };
    }

    setStaffList((prev) => [...(prev || []), newMember]);
    logAuditEvent?.({
      action: 'CREATE_STAFF_MEMBER',
      action_name: `Thêm nhân sự ${newMember.full_name}`,
      module: 'UsersManagement',
      target_id: newMember.id,
      target_name: newMember.email,
      details: `Vai trò: ${newMember.role_code} · Đơn vị: ${newMember.station_name}`,
    });
    return { success: true, staff: newMember };
  };

  const updateStaffMember = async (staffId, payload) => {
    const { userProfile, stations, staffList, setStaffList, logAuditEvent, refreshAdminComplianceBundle } = getCtx();
    const existing = (staffList || []).find((s) => String(s.id) === String(staffId));
    if (!existing) return { success: false, error: 'Không tìm thấy nhân sự cần cập nhật.' };
    if (existing.role_code === 'DIRECTOR' && userProfile?.role_code !== 'DIRECTOR') {
      return { success: false, error: 'RBAC_DENIED: Chỉ Giám đốc mới được chỉnh sửa tài khoản Giám đốc.' };
    }
    const check = validateStaffPayload({ ...existing, ...payload, id: existing.id }, userProfile, stations);
    if (!check.ok) return { success: false, error: check.error };
    const updated = { ...existing, ...check.record, id: existing.id };

    if (isSupabaseMode() && userProfile?.company_id) {
      const res = await upsertEmployeeBasicAndSensitive({
        companyId: userProfile.company_id,
        employee: { ...updated, id: existing.id },
        sensitive: payload?.sensitive || null,
      });
      if (res.error) return { success: false, error: res.error };
      if (typeof refreshAdminComplianceBundle === 'function') {
        await refreshAdminComplianceBundle({ silent: true });
      }
      logAuditEvent?.({
        action: 'UPDATE_STAFF_MEMBER',
        action_name: `Cập nhật nhân sự ${updated.full_name}`,
        module: 'UsersManagement',
        target_id: updated.id,
        target_name: updated.email || updated.full_name,
      });
      return { success: true, staff: res.data || updated };
    }

    setStaffList((prev) => (prev || []).map((s) => (String(s.id) === String(staffId) ? updated : s)));
    logAuditEvent?.({
      action: 'UPDATE_STAFF_MEMBER',
      action_name: `Cập nhật nhân sự ${updated.full_name}`,
      module: 'UsersManagement',
      target_id: updated.id,
      target_name: updated.email,
    });
    return { success: true, staff: updated };
  };

  const toggleStaffActive = async (staffId) => {
    const { userProfile, staffList, setStaffList, logAuditEvent, refreshAdminComplianceBundle } = getCtx();
    const existing = (staffList || []).find((s) => String(s.id) === String(staffId));
    if (!existing) return { success: false, error: 'Không tìm thấy tài khoản.' };
    if (existing.role_code === 'DIRECTOR' && userProfile?.role_code !== 'DIRECTOR') {
      return { success: false, error: 'RBAC_DENIED: Không thể khóa tài khoản Giám đốc.' };
    }
    if (existing.email && userProfile?.email && existing.email.toLowerCase() === userProfile?.email.toLowerCase()) {
      return { success: false, error: 'Không thể tự khóa tài khoản đang đăng nhập.' };
    }
    const nextActive = existing.is_active === false;

    if (isSupabaseMode() && userProfile?.company_id) {
      const res = await upsertEmployeeBasicAndSensitive({
        companyId: userProfile.company_id,
        employee: {
          ...existing,
          id: existing.id,
          is_active: nextActive,
          employment_status: nextActive ? 'ACTIVE' : 'RESIGNED',
          resigned_date: nextActive ? null : new Date().toISOString().slice(0, 10),
        },
      });
      if (res.error) return { success: false, error: res.error };
      if (typeof refreshAdminComplianceBundle === 'function') {
        await refreshAdminComplianceBundle({ silent: true });
      }
    } else {
      setStaffList((prev) =>
        (prev || []).map((s) => (String(s.id) === String(staffId) ? { ...s, is_active: nextActive } : s))
      );
    }

    logAuditEvent?.({
      action: nextActive ? 'UNLOCK_STAFF_ACCOUNT' : 'LOCK_STAFF_ACCOUNT',
      action_name: `${nextActive ? 'Mở khóa' : 'Khóa / Nghỉ việc'} nhân sự ${existing.full_name}`,
      module: 'UsersManagement',
      target_id: existing.id,
      target_name: existing.email || existing.full_name,
    });
    return { success: true, is_active: nextActive };
  };

  const resetStaffPassword = async (staff) => {
    const { userProfile, logAuditEvent } = getCtx();
    if (!staff?.email) return { success: false, error: 'Tài khoản thiếu Email đăng nhập.' };
    if (staff.role_code === 'DIRECTOR' && userProfile?.role_code !== 'DIRECTOR') {
      return { success: false, error: 'RBAC_DENIED: Không đủ quyền đặt lại mật khẩu Giám đốc.' };
    }
    logAuditEvent?.({
      action: 'RESET_STAFF_PASSWORD',
      action_name: `Yêu cầu đặt lại mật khẩu cho ${staff.full_name}`,
      module: 'UsersManagement',
      target_id: staff.id,
      target_name: staff.email,
    });
    if (isSupabaseMode() && isSupabaseConfigured && supabase) {
      const { error } = await supabase.auth.resetPasswordForEmail(staff.email);
      if (error) return { success: false, error: error.message };
    }
    return { success: true, email: staff.email };
  };

  const updatePayrollEmployee = (empId, field, value) => {
    const { setPayrollRecords } = getCtx();
    const stringFields = new Set(['full_name', 'bank_info', 'expense_account', 'note', 'status']);
    setPayrollRecords((prev) =>
      (prev || []).map((emp) =>
        String(emp.id) === String(empId) || String(emp.employee_id) === String(empId)
          ? { ...emp, [field]: stringFields.has(field) ? value : Number(value || 0) }
          : emp
      )
    );
  };

  const savePayrollBatch = async (periodMonth, records = []) => {
    const { userProfile, setPayrollRecords, refreshAdminComplianceBundle } = getCtx();
    if (isSupabaseMode() && userProfile?.company_id) {
      const res = await upsertPayrollBatchRemote({
        companyId: userProfile.company_id,
        periodMonth,
        records,
      });
      if (res.error) return { success: false, error: res.error };
      setPayrollRecords(res.data || []);
      if (typeof refreshAdminComplianceBundle === 'function') {
        await refreshAdminComplianceBundle({ periodMonthOverride: periodMonth, silent: true });
      }
      return { success: true, data: res.data || [] };
    }
    setPayrollRecords(records);
    return { success: true, data: records };
  };

  const updateAttendanceCell = async (monthKey, empKey, day, data) => {
    const { staffList, setAttendanceMatrices } = getCtx();
    setAttendanceMatrices((prev) => {
      const monthData = prev?.[monthKey] || { status: 'DRAFT', records: {} };
      if (monthData.status === 'POSTED') return prev;
      const empRecords = monthData.records?.[empKey] || {};
      const newCell = { ...(empRecords[day] || {}), ...data };
      return {
        ...(prev || {}),
        [monthKey]: {
          ...monthData,
          records: {
            ...(monthData.records || {}),
            [empKey]: { ...empRecords, [day]: newCell },
          },
        },
      };
    });

    if (isSupabaseMode()) {
      const emp = (staffList || []).find(
        (s) => String(s.id) === String(empKey) || String(s.employee_code || s.emp_code) === String(empKey)
      );
      if (emp?.id) {
        const workDate = `${monthKey}-${String(day).padStart(2, '0')}`;
        await saveAttendanceBatchRemote({
          periodMonth: monthKey,
          rows: [
            {
              employee_id: emp.id,
              work_date: workDate,
              shift_code: data?.code || '1',
              work_units: Number(data?.workUnits ?? (data?.code === 'KL' || data?.code === 'R' ? 0 : 1)),
              overtime_hours: Number(data?.otHours ?? 0),
              extra_shift_count: Number(data?.extraShiftCount ?? 0),
              holiday_days: Number(data?.holidayDays ?? (data?.code === 'HL' || data?.code === 'L' ? 1 : 0)),
              late_minutes: Number(data?.lateMinutes ?? 0),
              note: data?.note || '',
            },
          ],
        });
      }
    }
  };

  const batchUpdateAttendance = async (monthKey, recordsToUpdate, mode = 'MERGE') => {
    const { staffList, setAttendanceMatrices } = getCtx();
    setAttendanceMatrices((prev) => {
      const monthData = prev?.[monthKey] || { status: 'DRAFT', records: {} };
      if (monthData.status === 'POSTED') return prev;
      const currentRecords = monthData.records || {};
      const newRecords = { ...currentRecords };

      Object.keys(recordsToUpdate || {}).forEach((empKey) => {
        const incomingDays = recordsToUpdate[empKey] || {};
        const existingDays = currentRecords[empKey] || {};
        if (mode === 'OVERWRITE') {
          newRecords[empKey] = { ...existingDays, ...incomingDays };
        } else {
          const merged = { ...existingDays };
          Object.keys(incomingDays).forEach((day) => {
            if (!existingDays[day] || !existingDays[day].code) merged[day] = incomingDays[day];
          });
          newRecords[empKey] = merged;
        }
      });

      return { ...(prev || {}), [monthKey]: { ...monthData, records: newRecords } };
    });

    if (isSupabaseMode()) {
      const rows = [];
      Object.entries(recordsToUpdate || {}).forEach(([empKey, dayMap]) => {
        const emp = (staffList || []).find(
          (s) => String(s.id) === String(empKey) || String(s.employee_code || s.emp_code) === String(empKey)
        );
        if (!emp?.id) return;
        Object.entries(dayMap || {}).forEach(([day, cell]) => {
          rows.push({
            employee_id: emp.id,
            work_date: `${monthKey}-${String(day).padStart(2, '0')}`,
            shift_code: cell?.code || '1',
            work_units: Number(cell?.workUnits ?? (cell?.code === 'KL' || cell?.code === 'R' ? 0 : 1)),
            overtime_hours: Number(cell?.otHours ?? 0),
            extra_shift_count: Number(cell?.extraShiftCount ?? 0),
            holiday_days: Number(cell?.holidayDays ?? (cell?.code === 'HL' || cell?.code === 'L' ? 1 : 0)),
            late_minutes: Number(cell?.lateMinutes ?? 0),
            note: cell?.note || '',
          });
        });
      });
      if (rows.length > 0) {
        return await saveAttendanceBatchRemote({ periodMonth: monthKey, rows });
      }
    }
    return { data: { success: true }, error: null };
  };

  const lockAttendanceMonth = async (monthKey, currentUser) => {
    const { userProfile, setAttendanceMatrices, logAuditEvent } = getCtx();
    if (!monthKey) return false;
    const user = currentUser || userProfile || {};
    const userName = user.full_name || user.name || 'Người dùng';

    if (isSupabaseMode()) {
      const res = await lockAttendanceMonthRemote({ periodMonth: monthKey });
      if (res.error) return false;
    }

    setAttendanceMatrices((prev) => {
      const cur = prev?.[monthKey] || { status: 'DRAFT', records: {} };
      return {
        ...(prev || {}),
        [monthKey]: { ...cur, status: 'POSTED', lockedBy: userName, lockedAt: new Date().toISOString() },
      };
    });

    if (!isSupabaseMode()) {
      logAuditEvent?.({
        action: 'LOCK_ATTENDANCE',
        action_name: 'Chốt bảng công tháng',
        module: 'attendance',
        module_name: 'Chấm công & Tiền lương',
        target_id: monthKey,
        target_name: `Bảng công tháng ${monthKey}`,
        note: `Chốt công và khóa sửa bảng công tháng ${monthKey}`,
        user,
      });
    }
    return true;
  };

  const unlockAttendanceMonth = async (monthKey, reason, currentUser) => {
    const { userProfile, setAttendanceMatrices, logAuditEvent } = getCtx();
    if (!monthKey) return { success: false, message: 'Thiếu tháng cần mở khóa' };
    const user = currentUser || userProfile || {};
    const role = user.role_code;
    if (role !== 'DIRECTOR' && role !== 'ACCOUNTANT') {
      return { success: false, message: 'Chỉ Giám Đốc hoặc Kế Toán mới có quyền mở khóa bảng công tháng!' };
    }
    if (!reason || reason.trim().length < 5) {
      return { success: false, message: 'Bắt buộc nhập lý do mở khóa chi tiết (tối thiểu 5 ký tự)!' };
    }

    if (isSupabaseMode()) {
      const res = await unlockAttendanceMonthRemote({ periodMonth: monthKey, reason: reason.trim() });
      if (res.error) return { success: false, message: res.error };
    }

    const userName = user.full_name || user.name || 'Người dùng';
    setAttendanceMatrices((prev) => {
      const cur = prev?.[monthKey] || { status: 'POSTED', records: {} };
      return {
        ...(prev || {}),
        [monthKey]: {
          ...cur,
          status: 'DRAFT',
          last_unlocked_by: userName,
          last_unlocked_at: new Date().toISOString(),
          last_unlock_reason: reason.trim(),
        },
      };
    });

    if (!isSupabaseMode()) {
      logAuditEvent?.({
        action: 'UNLOCK_ATTENDANCE',
        action_name: 'Mở khóa sửa bảng công tháng',
        module: 'attendance',
        module_name: 'Chấm công & Tiền lương',
        target_id: monthKey,
        target_name: `Bảng công tháng ${monthKey}`,
        note: `Mở khóa bảng công tháng ${monthKey}. Lý do: ${reason.trim()}`,
        user,
      });
    }
    return { success: true };
  };

  const runPayrollAccountingAndPayment = async (periodMonth, summary = {}) => {
    const {
      userProfile,
      setManualJournalEntries,
      setMonthlyClosingSteps,
      setRequests,
      refreshAccountingPeriod,
      refreshAdminComplianceBundle,
    } = getCtx();

    if (isSupabaseMode()) {
      const res = await postPayrollToLedgerRpc({ periodMonth });
      if (res.error) return { success: false, message: res.error };
      if (typeof refreshAccountingPeriod === 'function') {
        await refreshAccountingPeriod({ periodMonthOverride: periodMonth, silent: true });
      }
      if (typeof refreshAdminComplianceBundle === 'function') {
        await refreshAdminComplianceBundle({ periodMonthOverride: periodMonth, silent: true });
      }
      return { success: true, ...(res.data || {}) };
    }

    const voucherPrefix = `TL-${periodMonth.replace('-', '')}`;
    const entryDate = getLastDayOfMonth(periodMonth);
    const totalGross = Number(summary.stationGross || 0) + Number(summary.officeGross || 0);
    if (totalGross <= 0) {
      return {
        success: false,
        message: `Tháng ${periodMonth} chưa có dữ liệu công/lương (Tổng lương = 0 ₫). Vui lòng điền bảng công trước!`,
      };
    }

    const entries = [];
    if (summary.stationGross > 0) {
      entries.push({
        id: `${voucherPrefix}-641`,
        entry_date: entryDate,
        voucher_no: `${voucherPrefix}-01`,
        source_module: 'Tiền lương & Nhân sự',
        station_code: 'TRAM_XANG',
        description: `Hạch toán tiền lương khối Cửa hàng xăng dầu kỳ ${periodMonth}`,
        debit_account: '6411',
        credit_account: '334',
        amount: Math.round(summary.stationGross),
        is_auto: true,
        doc_status: 'POSTED',
        created_at: new Date().toISOString(),
      });
    }
    if (summary.officeGross > 0) {
      entries.push({
        id: `${voucherPrefix}-642`,
        entry_date: entryDate,
        voucher_no: `${voucherPrefix}-02`,
        source_module: 'Tiền lương & Nhân sự',
        station_code: 'VP',
        description: `Hạch toán tiền lương khối Quản lý Văn phòng kỳ ${periodMonth}`,
        debit_account: '6421',
        credit_account: '334',
        amount: Math.round(summary.officeGross),
        is_auto: true,
        doc_status: 'POSTED',
        created_at: new Date().toISOString(),
      });
    }
    if (summary.employerInsurance > 0) {
      const salesShare = totalGross > 0 ? Math.round(summary.employerInsurance * (Number(summary.stationGross || 0) / totalGross)) : 0;
      const officeShare = Math.max(0, Math.round(summary.employerInsurance) - salesShare);
      if (salesShare > 0) {
        entries.push({
          id: `${voucherPrefix}-bhxh-dn-641`,
          entry_date: entryDate,
          voucher_no: `${voucherPrefix}-03`,
          source_module: 'Tiền lương & Nhân sự',
          station_code: 'TRAM_XANG',
          description: `Trích BHXH DN chịu khối Trạm (21,5%) kỳ ${periodMonth}`,
          debit_account: '6411',
          credit_account: '338',
          amount: salesShare,
          is_auto: true,
          doc_status: 'POSTED',
          created_at: new Date().toISOString(),
        });
      }
      if (officeShare > 0) {
        entries.push({
          id: `${voucherPrefix}-bhxh-dn-642`,
          entry_date: entryDate,
          voucher_no: `${voucherPrefix}-03`,
          source_module: 'Tiền lương & Nhân sự',
          station_code: 'VP',
          description: `Trích BHXH DN chịu khối VP (21,5%) kỳ ${periodMonth}`,
          debit_account: '6421',
          credit_account: '338',
          amount: officeShare,
          is_auto: true,
          doc_status: 'POSTED',
          created_at: new Date().toISOString(),
        });
      }
    }
    if (summary.employeeInsurance > 0) {
      entries.push({
        id: `${voucherPrefix}-bhxh-nld`,
        entry_date: entryDate,
        voucher_no: `${voucherPrefix}-04`,
        source_module: 'Tiền lương & Nhân sự',
        station_code: 'TOAN_CTY',
        description: `Khấu trừ BHXH NLĐ chịu (10,5%) kỳ ${periodMonth}`,
        debit_account: '334',
        credit_account: '338',
        amount: Math.round(summary.employeeInsurance),
        is_auto: true,
        doc_status: 'POSTED',
        created_at: new Date().toISOString(),
      });
    }
    if (summary.totalPit > 0) {
      entries.push({
        id: `${voucherPrefix}-tncn`,
        entry_date: entryDate,
        voucher_no: `${voucherPrefix}-05`,
        source_module: 'Tiền lương & Nhân sự',
        station_code: 'TOAN_CTY',
        description: `Khấu trừ Thuế TNCN kỳ ${periodMonth}`,
        debit_account: '334',
        credit_account: '3335',
        amount: Math.round(summary.totalPit),
        is_auto: true,
        doc_status: 'POSTED',
        created_at: new Date().toISOString(),
      });
    }

    setManualJournalEntries((prev) => [
      ...entries,
      ...(Array.isArray(prev) ? prev : []).filter((e) => !(e.voucher_no || '').startsWith(voucherPrefix)),
    ]);
    setMonthlyClosingSteps((prev) => ({
      ...(prev || {}),
      [periodMonth]: {
        ...((prev || {})[periodMonth] || {}),
        STEP_1_SALARY: {
          status: 'POSTED',
          voucher_no: `${voucherPrefix}-01`,
          posted_at: new Date().toISOString(),
          posted_by: userProfile?.full_name || 'Kế toán',
          entry_ids: entries.map((e) => e.id),
        },
      },
    }));

    const payReqCode = `#UNC-LUONG-${periodMonth.replace('-', '')}`;
    const newPayReq = {
      id: Date.now(),
      request_code: payReqCode,
      station_id: null,
      station_name: 'Toàn Công Ty',
      requester_name: userProfile?.full_name,
      requester_email: userProfile?.email,
      request_type: 'PAYMENT',
      title: `Thanh toán lương thực lĩnh tháng ${periodMonth} cho CBNV (${summary.employeeCount || 0} nhân sự)`,
      amount: summary.totalNetPay || 0,
      beneficiary_info: `Danh sách chuyển khoản lương tháng ${periodMonth}`,
      reason: `Chi trả lương thực lĩnh kỳ ${periodMonth}.`,
      status: 'CHECKED',
      is_printed: false,
      created_at: new Date().toISOString(),
      approvals: [],
    };
    setRequests((prev) => [newPayReq, ...(prev || []).filter((r) => r.request_code !== payReqCode)]);
    return { success: true, ...newPayReq };
  };

  const loadSamplePayrollPack = (monthKey = '2026-11', preset = 'TEST_PACK_38M') => {
    if (isSupabaseMode()) {
      return {
        success: false,
        count: 0,
        message: 'Chế độ Supabase (Production) không cho phép nạp bảng lương mẫu giả lập.',
      };
    }
    const { devSeeds, setPayrollRecords, setAttendanceMatrices, setSystemConfig } = getCtx();
    const [yStr, mStr] = String(monthKey || '2026-11').split('-');
    const year = parseInt(yStr, 10) || 2026;
    const month = parseInt(mStr, 10) || 11;
    const daysInMonth = new Date(year, month, 0).getDate();

    let targetRecords = devSeeds?.INITIAL_PAYROLL_RECORDS || [];
    if (preset === 'TEST_PACK_38M') {
      targetRecords = [
        { id: 'pay-tp-1', emp_code: 'NV-001', full_name: 'Phạm Thị Yến', role_name: 'Phó Giám Đốc', department_code: 'VP', expense_account: '642', standard_days: 26, day_shifts: 26, night_shifts: 0, base_salary: 18000000, hazard_meal_allowance: 0, station_liters: 0, commission_per_liter: 0, dependents_count: 0, bank_info: 'ACB - 118686001' },
        { id: 'pay-tp-2', emp_code: 'NV-004', full_name: 'Lê Trọng Hùng', role_name: 'Cửa Hàng Trưởng Trạm 01', department_code: 'HSP-CH01', expense_account: '641', standard_days: 26, day_shifts: 26, night_shifts: 0, base_salary: 10000000, hazard_meal_allowance: 0, station_liters: 0, commission_per_liter: 0, dependents_count: 0, bank_info: 'ACB - 118686002' },
        { id: 'pay-tp-3', emp_code: 'NV-005', full_name: 'Nguyễn Văn Nam', role_name: 'Cửa Hàng Trưởng Trạm 02', department_code: 'HSP-CH02', expense_account: '641', standard_days: 26, day_shifts: 26, night_shifts: 0, base_salary: 10000000, hazard_meal_allowance: 0, station_liters: 0, commission_per_liter: 0, dependents_count: 0, bank_info: 'ACB - 118686003' },
      ];
      setSystemConfig((prev) => ({
        ...prev,
        payrollConfig: {
          ...(prev?.payrollConfig || {}),
          insuranceRates: {
            ...(prev?.payrollConfig?.insuranceRates || {}),
            employer_bhxh: 17.5,
            employer_bhyt: 3,
            employer_bhtn: 1,
            employer_kpcd: 0,
            employee_bhxh: 8,
            employee_bhyt: 1.5,
            employee_bhtn: 1,
          },
        },
      }));
    }

    setPayrollRecords(targetRecords);
    const records = {};
    targetRecords.forEach((emp) => {
      records[emp.emp_code] = {};
      let workCount = 0;
      for (let d = 1; d <= daysInMonth; d++) {
        const dow = new Date(year, month - 1, d).getDay();
        if (dow !== 0 && workCount < 26) {
          records[emp.emp_code][d] = { code: 'X', otHours: 0, lateMinutes: 0, note: '' };
          workCount++;
        }
      }
      for (let d = 1; d <= daysInMonth && workCount < 26; d++) {
        if (!records[emp.emp_code][d]) {
          records[emp.emp_code][d] = { code: 'P', otHours: 0, lateMinutes: 0, note: 'Nghỉ bù/phép chuẩn tháng' };
          workCount++;
        }
      }
    });

    setAttendanceMatrices((prev) => ({
      ...(prev || {}),
      [monthKey]: { status: 'DRAFT', lockedBy: '', lockedAt: '', records },
    }));
    return { success: true, count: targetRecords.length };
  };

  return {
    addStaffMember,
    updateStaffMember,
    toggleStaffActive,
    resetStaffPassword,
    updatePayrollEmployee,
    savePayrollBatch,
    updateAttendanceCell,
    batchUpdateAttendance,
    lockAttendanceMonth,
    unlockAttendanceMonth,
    runPayrollAccountingAndPayment,
    loadSamplePayrollPack,
  };
};
