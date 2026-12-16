import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import {
  useData,
  calculateVietnamPIT2026,
  calculateEmployeeAttendanceSummary,
} from '../contexts/DataContext';
import PrintCompanyHeader from '../components/PrintCompanyHeader';
import CurrencyInput from '../components/CurrencyInput';
import numberToVietnameseWords from '../utils/numberToVietnameseWords';
import AttendanceImportModal, {
  exportAttendanceExcelTemplate,
} from '../components/AttendanceImportModal';
import { maskCCCD, maskTaxCode, maskBankAccount } from '../utils/piiMasking';
import { revealSensitiveFieldWithAudit } from '../services/hrService';
import { isSupabaseMode } from '../utils/dataMode';
import PayrollPayslipPrint from '../components/PayrollPayslipPrint';
import {
  EmployeeDirectoryPanel,
  Payroll2026BonusAndExportBar,
} from '../components/HrPayroll2026Workspace';
import { Badge, Button } from '../components/ui/IndustrialUI';
import ExcelImportExportBar from '../components/ExcelImportExportBar';

// Bộ mã ký hiệu chấm công chuẩn 2026 (hỗ trợ cả mã mẫu 2026 và mã cũ)
const ATTENDANCE_CODE_LABELS = {
  '1': { label: 'Đi làm đủ công', points: 1.0, color: 'bg-emerald-100 text-emerald-800 border-emerald-300' },
  X: { label: 'Đi làm cả ngày', points: 1.0, color: 'bg-emerald-100 text-emerald-800 border-emerald-300' },
  'X/2': { label: 'Làm việc nửa ngày', points: 0.5, color: 'bg-amber-100 text-amber-800 border-amber-300' },
  P: { label: 'Nghỉ phép năm (hưởng lương)', points: 1.0, color: 'bg-[var(--teal-soft)] text-[var(--teal)] border-[var(--teal)]/30' },
  'P/2': { label: 'Nghỉ nửa ngày phép', points: 0.5, color: 'bg-teal-50 text-teal-800 border-teal-200' },
  R: { label: 'Nghỉ không lương', points: 0, color: 'bg-rose-100 text-rose-800 border-rose-300' },
  'R/2': { label: 'Nghỉ không lương 1/2 ngày', points: 0.5, color: 'bg-rose-50 text-rose-700 border-rose-200' },
  HL: { label: 'Nghỉ Quốc lễ (hưởng lương)', points: 1.0, color: 'bg-indigo-100 text-indigo-800 border-indigo-300' },
  'CĐ': { label: 'Nghỉ chế độ (cưới/tang)', points: 1.0, color: 'bg-sky-100 text-sky-800 border-sky-300' },
  NB: { label: 'Nghỉ bù', points: 1.0, color: 'bg-cyan-100 text-cyan-800 border-cyan-300' },
  'NB/2': { label: 'Nghỉ bù 1/2 ngày', points: 0.5, color: 'bg-cyan-50 text-cyan-700 border-cyan-200' },
  CT: { label: 'Công tác', points: 1.0, color: 'bg-blue-100 text-blue-800 border-blue-300' },
  BH: { label: 'Nghỉ BHXH (ốm, thai sản)', points: 0, color: 'bg-orange-100 text-orange-800 border-orange-300' },
  NV: { label: 'Đã nghỉ việc', points: 0, color: 'bg-slate-200 text-slate-600 border-slate-300' },
  C1: { label: 'Ca 1 (Sáng 06-14h)', points: 1.0, color: 'bg-teal-100 text-teal-800 border-teal-300' },
  C2: { label: 'Ca 2 (Chiều 14-22h)', points: 1.0, color: 'bg-cyan-100 text-cyan-800 border-cyan-300' },
  C3: { label: 'Ca 3 (Đêm 22-06h)', points: 1.0, color: 'bg-purple-100 text-purple-800 border-purple-300' },
  L: { label: 'Nghỉ lễ, tết', points: 1.0, color: 'bg-[var(--surface-muted)] text-[var(--ink)] border-[var(--line)]' },
  K: { label: 'Nghỉ không lương', points: 0, color: 'bg-rose-100 text-rose-800 border-rose-300' },
};

export default function HRPayroll({ setActiveTab }) {
  const { userProfile } = useAuth();
  const {
    stations = [],
    staffList = [],
    shiftLogs = [],
    payrollRecords,
    updatePayrollEmployee,
    savePayrollBatch,
    attendanceMatrices,
    systemConfig,
    isPeriodLocked,
    updateAttendanceCell,
    batchUpdateAttendance,
    lockAttendanceMonth,
    unlockAttendanceMonth,
    runPayrollAccountingAndPayment,
    loadSamplePayrollPack,
    addStaffMember,
    updateStaffMember,
    refreshAdminComplianceBundle,
    logAuditEvent,
  } = useData();
  const [bulkPayslipRecords, setBulkPayslipRecords] = useState([]);
  const [isPayslipPrintOpen, setIsPayslipPrintOpen] = useState(false);

  // Tab chuyển đổi: MATRIX (Ma trận chấm công) | PAYROLL (Bảng tính lương & BHXH) | PRINT (In bảng công A4)
  const [activeSubTab, setActiveSubTab] = useState('MATRIX');
  const [periodMonth, setPeriodMonth] = useState(() => {
    const now = new Date(Date.now() + (new Date().getTimezoneOffset() + 420) * 60000);
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });
  const [stationFilter, setStationFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [successBanner, setSuccessBanner] = useState('');
  const [uiErrorBanner, setUiErrorBanner] = useState('');
  const [confirmDialog, setConfirmDialog] = useState(null);
  const notifyUiError = (msg) => {
    setUiErrorBanner(msg || 'Có lỗi xảy ra.');
    setTimeout(() => setUiErrorBanner(''), 7000);
  };

  // Modal Phiếu lương cá nhân (Payslip - NOTE 4)
  const [selectedPayslipEmp, setSelectedPayslipEmp] = useState(null);
  const [payslipCopiedToast, setPayslipCopiedToast] = useState(false);
  const [revealedPiiMap, setRevealedPiiMap] = useState({});

  const handleToggleRevealPii = async (emp) => {
    const empKey = emp.emp_code || emp.id;
    const isCurrentlyRevealed = Boolean(revealedPiiMap[empKey]);
    if (isCurrentlyRevealed) {
      setRevealedPiiMap((prev) => ({ ...prev, [empKey]: false }));
      return;
    }
    const res = await revealSensitiveFieldWithAudit({
      actor: userProfile,
      employeeId: empKey,
      employeeName: emp.full_name,
      fieldName: 'CCCD_MST_BANK_ACCOUNT',
    });
    if (!res.allowed) {
      notifyUiError(res.error || 'Bạn không có quyền xem thông tin định danh cá nhân (PII).');
      return;
    }
    setRevealedPiiMap((prev) => ({ ...prev, [empKey]: true }));
    setSuccessBanner(`Đã giải mã hiển thị thông tin PII của ${emp.full_name} và ghi Nhật ký Kiểm toán.`);
  };

  // Modal import file Excel
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);

  // Modal mở khóa bảng công tháng (Dành riêng cho DIRECTOR & ACCOUNTANT)
  const [isUnlockModalOpen, setIsUnlockModalOpen] = useState(false);
  const [unlockReason, setUnlockReason] = useState('');
  const [unlockError, setUnlockError] = useState('');

  // Popover chỉnh sửa từng ô chấm công
  const [editingCell, setEditingCell] = useState(null); // { empKey, day, rect, currentData }
  const popoverRef = useRef(null);

  // Phân quyền 4 vai trò
  const roleCode = userProfile?.role_code || 'GUEST';
  const isDirectorOrAccountant = roleCode === 'DIRECTOR' || roleCode === 'ACCOUNTANT';
  const isStationMgr = roleCode === 'STATION_MGR';
  const isSales = roleCode === 'SALES';

  // Giải mã mã trạm phụ trách động từ userProfile.station_code hoặc danh sách stations (UUID-safe)
  const mgrStationCode = useMemo(() => {
    if (!isStationMgr) return '';
    if (userProfile?.station_code) return userProfile.station_code;
    const matched = (Array.isArray(stations) ? stations : []).find(
      (s) => String(s.id) === String(userProfile?.station_id)
    );
    return matched?.station_code || '';
  }, [isStationMgr, userProfile?.station_code, userProfile?.station_id, stations]);

  // Khóa lọc trạm đối với Cửa hàng trưởng (STATION_MGR)
  useEffect(() => {
    if (isStationMgr && mgrStationCode) {
      setStationFilter(mgrStationCode);
    }
  }, [isStationMgr, mgrStationCode]);

  // Kiểm tra trạng thái khóa sổ kỳ kế toán & trạng thái chốt công tháng
  const periodLocked = isPeriodLocked ? isPeriodLocked(`${periodMonth}-01`) : false;
  const monthData = attendanceMatrices?.[periodMonth] || { status: 'DRAFT', records: {} };
  const isMonthPosted = monthData.status === 'POSTED';
  const canEdit = !periodLocked && !isMonthPosted && (isDirectorOrAccountant || isStationMgr);

  // Tính số ngày và mảng các ngày của tháng đang chọn
  const [yearStr, monthStr] = String(periodMonth || '2026-11').split('-');
  const year = parseInt(yearStr, 10) || 2026;
  const month = parseInt(monthStr, 10) || 11;
  const daysInMonth = new Date(year, month, 0).getDate();

  const monthDays = useMemo(() => {
    const list = [];
    const dowNames = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
    for (let d = 1; d <= daysInMonth; d++) {
      const date = new Date(year, month - 1, d);
      const dow = date.getDay();
      list.push({
        day: d,
        dow,
        dowName: dowNames[dow],
        isWeekend: dow === 0, // Chủ nhật
        isSaturday: dow === 6,
      });
    }
    return list;
  }, [year, month, daysInMonth]);

  // Lọc danh sách nhân viên theo phân quyền và bộ lọc
  const filteredEmployees = useMemo(() => {
    return (payrollRecords || []).filter((emp) => {
      // Phân quyền STATION_MGR: chỉ thấy nhân viên thuộc trạm mình (fail-closed)
      if (isStationMgr) {
        if (!mgrStationCode || emp.department_code !== mgrStationCode) return false;
      } else if (stationFilter !== 'ALL') {
        if (emp.department_code !== stationFilter) return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchName = (emp.full_name || '').toLowerCase().includes(q);
        const matchCode = (emp.emp_code || '').toLowerCase().includes(q);
        const matchRole = (emp.role_name || '').toLowerCase().includes(q);
        if (!matchName && !matchCode && !matchRole) return false;
      }

      return true;
    });
  }, [payrollRecords, isStationMgr, userProfile, stationFilter, searchQuery]);

  // Đóng popover khi click ra ngoài
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target)) {
        setEditingCell(null);
      }
    };
    if (editingCell) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [editingCell]);

  // =========================================================================
  // LOGIC TÍNH LƯƠNG ĐỒNG BỘ TỰ ĐỘNG TỪ MA TRẬN CHẤM CÔNG (TAB 2)
  // =========================================================================
  const pYearStr = String(periodMonth || '2026-11').split('-')[0];
  const yearDeductions = systemConfig?.payrollConfig?.pitDeductionsByYear?.[pYearStr];
  const personalDeduction = Number(
    yearDeductions?.personal ?? systemConfig?.payrollConfig?.pitDeductions?.personal ?? (pYearStr === '2025' ? 11000000 : 15500000)
  );
  const dependentDeduction = Number(
    yearDeductions?.dependent ?? systemConfig?.payrollConfig?.pitDeductions?.dependent ?? (pYearStr === '2025' ? 4400000 : 6200000)
  );
  const standardWorkDays = Number(
    systemConfig?.workSchedule?.standardWorkDays || 26
  );

  const otRates = systemConfig?.workSchedule?.otRates || {
    weekday: 1.5,
    weekend: 2.0,
    holiday: 3.0,
    nightBonus: 0.3,
  };

  const employeeInsRate =
    ((Number(systemConfig?.payrollConfig?.insuranceRates?.employee_bhxh ?? 8) +
      Number(systemConfig?.payrollConfig?.insuranceRates?.employee_bhyt ?? 1.5) +
      Number(systemConfig?.payrollConfig?.insuranceRates?.employee_bhtn ?? 1)) /
      100);

  const employerInsRate =
    ((Number(systemConfig?.payrollConfig?.insuranceRates?.employer_bhxh ?? 17.5) +
      Number(systemConfig?.payrollConfig?.insuranceRates?.employer_bhyt ?? 3) +
      Number(systemConfig?.payrollConfig?.insuranceRates?.employer_bhtn ?? 1) +
      Number(systemConfig?.payrollConfig?.insuranceRates?.employer_kpcd ?? 0)) /
      100);

  const maxBhxhCap = Number(
    systemConfig?.payrollConfig?.insuranceRates?.max_bhxh_cap || 46800000
  );

  const formatVND = (num) =>
    new Intl.NumberFormat('vi-VN').format(Math.round(Number(num || 0)));

  // Bảng tính lương tự động liên kết dữ liệu chấm công từ ma trận
  const payrollDetails = useMemo(() => {
    return filteredEmployees.map((emp) => {
      const empKey = emp.emp_code || emp.id;
      const attSummary = calculateEmployeeAttendanceSummary(
        periodMonth,
        empKey,
        systemConfig,
        attendanceMatrices
      );

      const stdDays = Math.max(1, Number(emp.standard_days || standardWorkDays));
      const dailyBaseSalary = Number(emp.base_salary || 0) / stdDays;
      const hourlyBaseSalary = dailyBaseSalary / 8;

      // 1. Lương thời gian = (Lương cơ bản / ngày chuẩn) * paidDays
      const timeSalary = Math.round(dailyBaseSalary * attSummary.paidDays);

      // 2. Phụ cấp ca đêm = (Lương cơ bản / ngày chuẩn) * nightShiftDays * 30%
      const nightShiftAllowance = Math.round(
        dailyBaseSalary * attSummary.nightShiftDays * Number(otRates.nightBonus || 0.3)
      );

      // 3. Tiền tăng ca OT: 150% (T2-T7), 200% (CN), 300% (Lễ)
      const otSalary = Math.round(
        hourlyBaseSalary *
          (attSummary.ot150Hours * Number(otRates.weekday || 1.5) +
            attSummary.ot200Hours * Number(otRates.weekend || 2.0) +
            attSummary.ot300Hours * Number(otRates.holiday || 3.0))
      );

      // 4. Khoán lít vòi bơm
      const commissionSalary = Math.round(
        Number(emp.station_liters || 0) * Number(emp.commission_per_liter || 0)
      );

      // 5. Phụ cấp độc hại / cơm ca
      const allowance = Number(emp.hazard_meal_allowance || 0);

      // Tổng thu nhập Gross
      const grossSalary =
        timeSalary + nightShiftAllowance + otSalary + commissionSalary + allowance;

      // Bảo hiểm: Tính trên mức lương cơ bản (khống chế trần)
      const insBaseSalary = Math.min(Number(emp.base_salary || 0), maxBhxhCap);
      const employeeInsurance = Math.round(insBaseSalary * employeeInsRate);
      const employerInsurance = Math.round(insBaseSalary * employerInsRate);

      // Thuế TNCN (TK 3335 - NOTE 4)
      const dependentsCount = Number(emp.dependents_count || 0);
      const totalDeductions =
        employeeInsurance +
        personalDeduction +
        dependentsCount * dependentDeduction;
      const taxableIncome = Math.max(0, grossSalary - totalDeductions);
      const pitTax = calculateVietnamPIT2026(taxableIncome);

      // Khấu trừ bồi thường hao hụt / hụt két (TK 1388 - NOTE 4)
      const compensationDeduction = Number(emp.compensation_deduction || 0);

      // Tạm ứng lương (TK 141 nếu có)
      const salaryAdvance = Number(emp.salary_advance || 0);

      // Thực lĩnh (Net Pay)
      const netPay = Math.max(
        0,
        grossSalary - employeeInsurance - pitTax - compensationDeduction - salaryAdvance
      );

      return {
        ...emp,
        attSummary,
        timeSalary,
        nightShiftAllowance,
        otSalary,
        commissionSalary,
        grossSalary,
        employeeInsurance,
        employerInsurance,
        dependents_count: dependentsCount,
        taxableIncome,
        pitTax,
        compensation_deduction: compensationDeduction,
        salary_advance: salaryAdvance,
        netPay,
      };
    });
  }, [
    filteredEmployees,
    periodMonth,
    systemConfig,
    attendanceMatrices,
    standardWorkDays,
    otRates,
    employeeInsRate,
    employerInsRate,
    maxBhxhCap,
    personalDeduction,
    dependentDeduction,
  ]);

  // Tổng hợp quỹ lương toàn bộ danh sách hiển thị
  const payrollSummary = useMemo(() => {
    let stationGross = 0;
    let officeGross = 0;
    let totalEmployerInsurance = 0;
    let totalEmployeeInsurance = 0;
    let totalPit = 0;
    let totalComp = 0;
    let totalAdvance = 0;
    let totalNetPay = 0;
    let totalOtSalary = 0;

    payrollDetails.forEach((row) => {
      if (row.expense_account === '641') {
        stationGross += row.grossSalary;
      } else {
        officeGross += row.grossSalary;
      }
      totalEmployerInsurance += row.employerInsurance;
      totalEmployeeInsurance += row.employeeInsurance;
      totalPit += row.pitTax;
      totalComp += Number(row.compensation_deduction || 0);
      totalAdvance += Number(row.salary_advance || 0);
      totalNetPay += row.netPay;
      totalOtSalary += row.otSalary;
    });

    return {
      stationGross,
      officeGross,
      employerInsurance: totalEmployerInsurance,
      totalOtSalary,
      employeeInsurance: totalEmployeeInsurance,
      totalPit,
      totalComp,
      totalAdvance,
      totalNetPay,
      employeeCount: payrollDetails.length,
      totalGross: stationGross + officeGross,
    };
  }, [payrollDetails]);

  const handleCopyZaloPayslip = (emp) => {
    if (!emp) return;
    const lines = [
      '🏢 CÔNG TY TNHH MTV XĂNG DẦU HÀ SƠN (HÀ SƠN PETRO)',
      `📋 THÔNG BÁO PHIẾU LƯƠNG & KHẤU TRỪ THÁNG ${periodMonth}`,
      `👤 Nhân viên: ${emp.full_name} (${emp.emp_code})`,
      `💼 Chức danh: ${emp.role_name} • Bộ phận: ${emp.department_code}`,
      `💳 Tài khoản nhận: ${emp.bank_info || 'Tiền mặt'}`,
      '---------------------------------------------',
      '➕ I. CÁC KHOẢN THU NHẬP:',
      `• Lương ngày công: ${formatVND(emp.timeSalary)} đ (${(emp.attSummary?.paidDays || 0).toFixed(1)} công)`,
      ...(emp.nightShiftAllowance > 0 ? [`• Phụ cấp làm đêm: +${formatVND(emp.nightShiftAllowance)} đ (${emp.attSummary?.nightShiftDays || 0} ca)`] : []),
      ...(emp.otSalary > 0 ? [`• Tiền làm thêm OT: +${formatVND(emp.otSalary)} đ`] : []),
      ...(emp.commissionSalary > 0 ? [`• Khoán lít bán hàng: +${formatVND(emp.commissionSalary)} đ (${Number(emp.station_liters || 0).toLocaleString('vi-VN')} Lít)`] : []),
      ...(emp.hazard_meal_allowance > 0 ? [`• Phụ cấp độc hại & cơm: +${formatVND(emp.hazard_meal_allowance)} đ`] : []),
      `👉 TỔNG THU NHẬP (GROSS): ${formatVND(emp.grossSalary)} đ`,
      '---------------------------------------------',
      '➖ II. CÁC KHOẢN KHẤU TRỪ:',
      `• BHXH/BHYT/BHTN NLĐ (${(employeeInsRate * 100).toFixed(1).replace(/\.0$/, '')}%): -${formatVND(emp.employeeInsurance)} đ`,
      `• Thuế TNCN (TK 3335): -${formatVND(emp.pitTax)} đ (Giảm trừ: ${(personalDeduction / 1e6).toFixed(1).replace(/\.0$/, '')}M bản thân + ${emp.dependents_count || 0} người PT x ${(dependentDeduction / 1e6).toFixed(1).replace(/\.0$/, '')}M)`,
      ...(Number(emp.compensation_deduction || 0) > 0 ? [`• Khấu trừ bồi thường hao hụt/hụt két (TK 1388): -${formatVND(emp.compensation_deduction)} đ`] : []),
      ...(Number(emp.salary_advance || 0) > 0 ? [`• Tạm ứng lương (TK 141): -${formatVND(emp.salary_advance)} đ`] : []),
      `👉 TỔNG CÁC KHOẢN TRỪ: -${formatVND(emp.employeeInsurance + emp.pitTax + Number(emp.compensation_deduction || 0) + Number(emp.salary_advance || 0))} đ`,
      '---------------------------------------------',
      `💵 III. THỰC LĨNH CHUYỂN KHOẢN (NET PAY): ${formatVND(emp.netPay)} đ`,
      `(Bằng chữ: ${numberToVietnameseWords(emp.netPay)})`,
      '---------------------------------------------',
      '📌 Kế toán gửi anh/chị đối soát, mọi thắc mắc vui lòng phản hồi trước ngày 05!',
    ];

    navigator.clipboard.writeText(lines.join('\n'));
    setPayslipCopiedToast(true);
    setTimeout(() => setPayslipCopiedToast(false), 4000);
  };

  // Hạch toán lương tự động (TK 6411/641-BCC/6421/334/338/3382/3335 qua PKT)
  const handlePostPayroll = async () => {
    const payReq = await runPayrollAccountingAndPayment(periodMonth, payrollSummary);
    if (!payReq?.success) {
      notifyUiError(payReq?.message || 'Chưa có dữ liệu công/lương để hạch toán.');
      return;
    }
    const refNo = payReq.voucher_no || payReq.request_code || periodMonth;
    setSuccessBanner(
      `✓ Đã hạch toán bảng lương kỳ ${periodMonth} qua chứng từ ${refNo} (tách 6411 / 641-BCC / 6421 — Thực lĩnh: ${formatVND(payReq.total_net || payrollSummary.totalNetPay)} ₫).`
    );
    setTimeout(() => setSuccessBanner(''), 8000);
  };

  // Nạp dữ liệu chấm công & bảng lương mẫu Test Pack (38.000.000 đ)
  const handleLoadSamplePayroll = () => {
    if (typeof loadSamplePayrollPack !== 'function') return;
    loadSamplePayrollPack(periodMonth, 'TEST_PACK_38M');
    setSuccessBanner(
      `✓ Đã nạp dữ liệu chấm công & bảng lương mẫu tháng ${periodMonth} (3 nhân sự, đủ 26 ngày công: Lương gộp 38.000.000 ₫, TNCN 30.500 ₫, Thực lĩnh 33.979.500 ₫)!`
    );
    setTimeout(() => setSuccessBanner(''), 7000);
  };

  // =========================================================================
  // CÁC THAO TÁC MA TRẬN CHẤM CÔNG (TAB 1)
  // =========================================================================

  // Điền nhanh công đủ: Điền 'X' cho các ngày từ Thứ 2 đến Thứ 7 còn trống
  const handleQuickFill = () => {
    if (!canEdit) return;
    const recordsToUpdate = {};
    filteredEmployees.forEach((emp) => {
      const empKey = emp.emp_code || emp.id;
      recordsToUpdate[empKey] = {};
      monthDays.forEach(({ day, isWeekend }) => {
        if (!isWeekend) {
          recordsToUpdate[empKey][day] = {
            code: 'X',
            otHours: 0,
            lateMinutes: 0,
            note: '',
          };
        }
      });
    });

    batchUpdateAttendance(periodMonth, recordsToUpdate, 'MERGE', userProfile);
    setSuccessBanner(`✓ Đã điền nhanh công làm việc các ngày Thứ 2–Thứ 7 tháng ${periodMonth}!`);
    setTimeout(() => setSuccessBanner(''), 5000);
  };

  // Mở Popover khi click ô
  const handleCellClick = (e, empKey, day) => {
    if (!canEdit) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const currentCell = monthData?.records?.[empKey]?.[day] || {
      code: '',
      otHours: 0,
      lateMinutes: 0,
      note: '',
    };
    setEditingCell({
      empKey,
      day,
      rect,
      code: currentCell.code || '',
      otHours: currentCell.otHours || 0,
      note: currentCell.note || '',
    });
  };

  // Lưu giá trị ô từ Popover
  const handleSaveCell = (overrideCode = null) => {
    if (!editingCell) return;
    const finalCode = overrideCode !== null ? overrideCode : editingCell.code;
    updateAttendanceCell(
      periodMonth,
      editingCell.empKey,
      editingCell.day,
      {
        code: finalCode,
        otHours: Math.max(0, Number(editingCell.otHours || 0)),
        lateMinutes: 0,
        note: (editingCell.note || '').trim(),
      },
      userProfile
    );
    setEditingCell(null);
  };

  // Chốt công tháng
  const handleLockMonth = () => {
    if (!isDirectorOrAccountant) return;
    setConfirmDialog({
      title: `Chốt công tháng ${periodMonth}`,
      message: `Xác nhận chốt công tháng ${periodMonth}? Sau khi chốt, trạm không thể tự ý sửa đổi dữ liệu chấm công.`,
      tone: 'primary',
      confirmLabel: 'Xác nhận chốt công',
      onConfirm: async () => {
        setConfirmDialog(null);
        try {
          const res = await lockAttendanceMonth(periodMonth, userProfile);
          if (res?.success === false) {
            setUnlockError(res?.message || 'Không thể chốt công tháng.');
            return;
          }
          setSuccessBanner(`Đã chốt công tháng ${periodMonth} thành công.`);
          setTimeout(() => setSuccessBanner(''), 5000);
        } catch (err) {
          setUnlockError(err?.message || 'Lỗi chốt công tháng.');
        }
      },
    });
  };

  // Mở khóa sửa tháng (Dành riêng cho DIRECTOR/ACCOUNTANT)
  const handleConfirmUnlock = async () => {
    if (!unlockReason || unlockReason.trim().length < 5) {
      setUnlockError('Vui lòng nhập lý do mở khóa chi tiết (tối thiểu 5 ký tự).');
      return;
    }
    try {
      const res = await unlockAttendanceMonth(periodMonth, unlockReason, userProfile);
      if (res?.success) {
        setIsUnlockModalOpen(false);
        setUnlockReason('');
        setUnlockError('');
        setSuccessBanner(`Đã mở khóa bảng công tháng ${periodMonth}. Hệ thống đã ghi nhận lý do vào Nhật ký kiểm toán.`);
        setTimeout(() => setSuccessBanner(''), 6000);
      } else {
        setUnlockError(res?.message || 'Không thể mở khóa bảng công.');
      }
    } catch (err) {
      setUnlockError(err?.message || 'Lỗi mở khóa bảng công.');
    }
  };

  // Xử lý xác nhận sau khi Import từ Modal
  const handleConfirmImport = async (importedRecords, writeMode, meta) => {
    try {
      const res = await batchUpdateAttendance(periodMonth, importedRecords, writeMode, userProfile);
      if (res?.success === false) {
        setUnlockError(res?.message || 'Không thể import dữ liệu chấm công.');
        return;
      }
      setSuccessBanner(
        `Đã import thành công chấm công cho ${meta.validCount} nhân sự (${meta.mode === 'MATRIX' ? 'File mẫu Ma trận' : 'Máy chấm công'}).`
      );
      setTimeout(() => setSuccessBanner(''), 6000);
    } catch (err) {
      setUnlockError(err?.message || 'Lỗi import dữ liệu chấm công.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-2 print:hidden">
        <h1 className="text-[22px] leading-[30px] font-bold tracking-[-0.02em] text-[var(--ink)]">
          Lương & Chấm công
        </h1>

        <div className="soft-segmented self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setActiveSubTab('DIRECTORY')}
            className={`soft-segmented-btn ${activeSubTab === 'DIRECTORY' ? 'active' : ''}`}
          >
            <i className="ph ph-users-three text-sm"></i>
            <span>Hồ sơ nhân sự</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('MATRIX')}
            className={`soft-segmented-btn ${activeSubTab === 'MATRIX' ? 'active' : ''}`}
          >
            <i className="ph ph-calendar-check text-sm"></i>
            <span>Chấm công</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('PAYROLL')}
            className={`soft-segmented-btn ${activeSubTab === 'PAYROLL' ? 'active' : ''}`}
          >
            <i className="ph ph-currency-dollar-simple text-sm"></i>
            <span>Bảng lương</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('PRINT')}
            className={`soft-segmented-btn ${activeSubTab === 'PRINT' ? 'active' : ''}`}
          >
            <i className="ph ph-printer text-sm"></i>
            <span>In bảng công</span>
          </button>
        </div>

        {(userProfile?.role_code === 'DIRECTOR' || userProfile?.role_code === 'ACCOUNTANT') && (
          <ExcelImportExportBar
            schemaKey="EMPLOYEES"
            compact
            exportRows={(staffList.length > 0 ? staffList : payrollRecords || []).map((emp) => {
              const st = (stations || []).find(
                (s) => String(s.id) === String(emp.station_id) || s.station_code === emp.station_code
              );
              return {
                emp_code: emp.emp_code || emp.employee_code || '',
                full_name: emp.full_name || emp.name || '',
                role_title: emp.role_title || emp.position || '',
                station_code: st?.station_code || emp.station_code || 'VP',
                base_salary: Number(emp.base_salary || 0),
                insurance_salary: Number(emp.insurance_salary || 0),
                dependents_count: Number(emp.dependents_count ?? emp.dependents ?? 0),
                phone: emp.phone || '',
                bank_name: emp.bank_name || '',
                bank_account: emp.bank_account || '',
              };
            })}
            onImportRows={async (validRows) => {
              let count = 0;
              const failedRows = [];
              const existingCodes = new Set(
                (staffList || []).map((e) => String(e.emp_code || e.employee_code || '').trim().toUpperCase())
              );
              for (const r of validRows) {
                const code = String(r.emp_code || '').trim().toUpperCase();
                if (!code || existingCodes.has(code)) continue;
                const matchedSt = (stations || []).find(
                  (s) =>
                    String(s.station_code || s.code || '').toUpperCase() ===
                    String(r.station_code || '').trim().toUpperCase()
                );
                const roleTitle = String(r.role_title || 'Nhân viên bán hàng').trim();
                const titleLower = roleTitle.toLowerCase();
                const inferredRole =
                  titleLower.includes('kế toán') || titleLower.includes('ke toan')
                    ? 'ACCOUNTANT'
                    : (titleLower.includes('cửa hàng trưởng') || titleLower.includes('cht')) && matchedSt?.id
                      ? 'STATION_MGR'
                      : 'SALES';
                const cleanCodeSlug = code.toLowerCase().replace(/[^a-z0-9]/g, '') || `nv${Date.now()}`;
                const emailVal = String(r.email || '').trim() || `${cleanCodeSlug}@staff.local`;
                const res = await addStaffMember?.({
                  emp_code: code,
                  employee_code: code,
                  full_name: r.full_name,
                  email: emailVal,
                  role_code: inferredRole,
                  role_name: roleTitle,
                  role_title: roleTitle,
                  station_id: matchedSt?.id || null,
                  station_code: matchedSt?.station_code || r.station_code || 'VP',
                  phone: r.phone || '',
                  phone_number: r.phone || '',
                  base_salary: Number(r.base_salary || 0),
                  insurance_salary: Number(r.insurance_salary || 0),
                  dependents_count: Number(r.dependents_count || 0),
                  bank_name: r.bank_name || '',
                  bank_account: r.bank_account || '',
                  bank_account_no: r.bank_account || '',
                  status: 'ACTIVE',
                });
                if (res && res.success === false) {
                  failedRows.push(`${code}: ${res.error || 'Lỗi lưu DB'}`);
                  continue;
                }
                existingCodes.add(code);
                count += 1;
              }
              if (failedRows.length > 0) {
                throw new Error(
                  `Đã lưu ${count} nhân sự lên Supabase. Lỗi ${failedRows.length} dòng: ${failedRows.slice(0, 3).join(' | ')}`
                );
              }
              return {
                importedCount: count,
                message: count < validRows.length ? 'đã bỏ qua mã NV trùng & đồng bộ Supabase' : 'đã đồng bộ Supabase',
              };
            }}
            onNotify={({ type, text }) => {
              if (type === 'error') notifyUiError(text);
              else {
                setSuccessBanner(text);
                setTimeout(() => setSuccessBanner(''), 5500);
              }
            }}
          />
        )}
      </div>

      {uiErrorBanner && (
        <div className="px-4 py-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-xs font-medium text-[var(--flame)] flex items-center justify-between gap-2 print:hidden">
          <div className="flex items-center gap-2">
            <i className="ph ph-warning-circle text-base shrink-0"></i>
            <span>{uiErrorBanner}</span>
          </div>
          <button type="button" onClick={() => setUiErrorBanner('')} className="cursor-pointer">
            <i className="ph ph-x text-sm"></i>
          </button>
        </div>
      )}

      {/* Thông báo thành công nếu có */}
      {successBanner && (
        <div className="px-4 py-3 rounded-[var(--radius-md)] bg-[var(--ok-soft)] border border-[var(--ok)]/25 text-xs font-medium text-[var(--ok)] flex items-center gap-2 print:hidden">
          <i className="ph ph-check-circle text-base shrink-0"></i>
          <span>{successBanner}</span>
        </div>
      )}

      {/* ========================================================================= */}
      {/* THANH CÔNG CỤ LỌC & HÀNH ĐỘNG (.SOFT-CARD)                                */}
      {/* ========================================================================= */}
      <div className="bg-white rounded-[var(--radius-lg)] p-4-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 flex flex-wrap items-center justify-between gap-3 text-xs print:hidden">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Chọn tháng */}
          <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200/80 px-2.5 py-1 rounded-[var(--radius-md)]">
            <span className="text-slate-500 font-medium">Kỳ tháng:</span>
            <input
              type="month"
              value={periodMonth}
              onChange={(e) => setPeriodMonth(e.target.value)}
              className="bg-transparent font-bold text-slate-900 font-mono outline-none cursor-pointer"
            />
          </div>

          {/* Lọc Trạm / Bộ phận */}
          <select
            value={stationFilter}
            disabled={isStationMgr}
            onChange={(e) => setStationFilter(e.target.value)}
            className={`px-3 py-1.5 bg-white border border-slate-200/80 rounded-[var(--radius-md)] font-medium text-slate-800 ${
              isStationMgr ? 'bg-slate-100 cursor-not-allowed text-slate-500' : ''
            }`}
          >
            <option value="ALL">Toàn bộ Đơn vị (VP & Các Trạm)</option>
            <option value="VP">Khối Văn Phòng (VP)</option>
            <option value="KD">Phòng Kinh Doanh (KD)</option>
            {(stations || []).map((st) => (
              <option key={st.id} value={st.station_code || String(st.id)}>
                {st.station_code} — {st.station_name}
              </option>
            ))}
          </select>

          {/* Ô tìm kiếm nhân viên */}
          <div className="relative">
            <i className="ph ph-magnifying-glass absolute left-2.5 top-2 text-slate-400"></i>
            <input
              type="text"
              placeholder="Tìm mã / họ tên..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-8 pr-3 py-1.5 bg-white border border-slate-200/80 rounded-[var(--radius-md)] text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-500 w-44"
            />
          </div>

          {/* Badge Trạng thái Khóa sổ / Chốt công */}
          {periodLocked ? (
            <span className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 font-bold flex items-center gap-1">
              <i className="ph ph-lock-key"></i> Đã khóa sổ kỳ TT99
            </span>
          ) : isMonthPosted ? (
            <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold flex items-center gap-1">
              <i className="ph ph-lock-simple"></i> Đã chốt công tháng (Khóa)
            </span>
          ) : (
            <span className="px-2.5 py-1 rounded-lg bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30 font-bold flex items-center gap-1">
              <i className="ph ph-note-pencil"></i> Bản nháp (Đang chấm)
            </span>
          )}
        </div>

        {/* Nhóm nút hành động */}
        <div className="flex flex-wrap items-center gap-2">
          {activeSubTab === 'MATRIX' && (
            <>
              {/* Nút Điền nhanh đủ công */}
              <button
                type="button"
                disabled={!canEdit}
                onClick={handleQuickFill}
                className={`px-3 py-1.5 rounded-[var(--radius-md)] font-bold flex items-center gap-1 transition-all ${
                  canEdit
                    ? 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
                    : 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                }`}
                title="Tự động điền 'X' cho các ngày Thứ 2 đến Thứ 7 còn trống"
              >
                <i className="ph ph-lightning text-amber-500"></i>
                <span>Điền nhanh đủ công</span>
              </button>

              {/* Tải file mẫu Excel */}
              <button
                type="button"
                onClick={() => exportAttendanceExcelTemplate(periodMonth, filteredEmployees, systemConfig?.companyLegal)}
                className="px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-[var(--radius-md)] font-bold flex items-center gap-1 transition-all"
                title="Tải file mẫu Excel chứa danh sách nhân sự thực tế của tháng này"
              >
                <i className="ph ph-download-simple text-emerald-600"></i>
                <span>Tải mẫu (.xlsx)</span>
              </button>

              {/* Import Chấm công */}
              <button
                type="button"
                disabled={!canEdit}
                onClick={() => setIsImportModalOpen(true)}
                className={`px-3 py-1.5 rounded-[var(--radius-md)] font-bold flex items-center gap-1 transition-all ${
                  canEdit
                    ? 'bg-[var(--teal-soft)] hover:bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30'
                    : 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                }`}
                title="Import từ file Excel Ma trận hoặc Dữ liệu Máy chấm công"
              >
                <i className="ph ph-file-arrow-up text-[var(--teal)]"></i>
                <span>Import Chấm công</span>
              </button>

              {/* Nút Chốt công tháng / Mở khóa sửa */}
              {isDirectorOrAccountant && (
                <>
                  {!isMonthPosted ? (
                    <button
                      type="button"
                      disabled={periodLocked}
                      onClick={handleLockMonth}
                      className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-[var(--radius-md)] font-bold flex items-center gap-1 transition-all"
                      title="Chốt công tháng và khóa không cho phép sửa đổi dữ liệu"
                    >
                      <i className="ph ph-lock-simple"></i>
                      <span>Chốt công tháng</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={periodLocked}
                      onClick={() => setIsUnlockModalOpen(true)}
                      className="px-3.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 rounded-[var(--radius-md)] font-bold flex items-center gap-1 transition-all"
                      title="Mở khóa để hiệu chỉnh lại dữ liệu chấm công"
                    >
                      <i className="ph ph-lock-simple-open text-amber-600"></i>
                      <span>Mở khóa sửa</span>
                    </button>
                  )}
                </>
              )}
            </>
          )}

          {isDirectorOrAccountant && !isSupabaseMode() && (
            <button
              type="button"
              disabled={periodLocked}
              onClick={handleLoadSamplePayroll}
              className="px-3 py-1.5 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 rounded-[var(--radius-md)] font-bold flex items-center gap-1 transition-all cursor-pointer"
              title="Nạp nhanh 3 nhân sự + đủ 26 công khớp Test Pack (chỉ Local Demo)"
            >
              <i className="ph ph-database text-teal-600"></i>
              <span>Nạp Lương Mẫu Test (38M)</span>
            </button>
          )}

          {activeSubTab === 'PAYROLL' && isDirectorOrAccountant && (
            <button
              type="button"
              onClick={handlePostPayroll}
              className="px-4 py-1.5 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-[var(--radius-md)] font-bold flex items-center gap-1.5 transition-all cursor-pointer"
            >
              <i className="ph ph-paper-plane-tilt"></i>
              <span>Hạch Toán Bảng Lương (TT99)</span>
            </button>
          )}
        </div>
      </div>

      {/* TAB 0: HỒ SƠ NHÂN SỰ 2026 (employees_basic + employees_sensitive) */}
      {activeSubTab === 'DIRECTORY' && (
        <EmployeeDirectoryPanel
          staffList={staffList}
          stations={stations}
          userProfile={userProfile}
          isDirectorOrAccountant={isDirectorOrAccountant}
          onRefresh={() => refreshAdminComplianceBundle?.({ periodMonthOverride: periodMonth, silent: true })}
          onSaveLocal={async (emp) => (emp.id ? updateStaffMember?.(emp.id, emp) : addStaffMember?.(emp))}
          onNotify={(msg) => { setSuccessBanner(msg); setTimeout(() => setSuccessBanner(''), 5000); }}
          onError={notifyUiError}
        />
      )}

      {/* KHỐI THƯỞNG SẢN LƯỢNG & XUẤT DS CK / IN PHIẾU LƯƠNG 2026 */}
      {activeSubTab === 'PAYROLL' && (
        <Payroll2026BonusAndExportBar
          periodMonth={periodMonth}
          stations={stations}
          staffList={staffList}
          payrollRecords={payrollRecords}
          shiftLogs={shiftLogs}
          systemConfig={systemConfig}
          isDirectorOrAccountant={isDirectorOrAccountant}
          onApplyCalculatedBatch={savePayrollBatch}
          onOpenBulkPayslip={(recs) => {
            setBulkPayslipRecords(recs || []);
            setIsPayslipPrintOpen(true);
          }}
          onAudit={logAuditEvent}
          onNotify={(msg) => { setSuccessBanner(msg); setTimeout(() => setSuccessBanner(''), 6000); }}
          onError={notifyUiError}
        />
      )}

      {/* ========================================================================= */}
      {/* TAB 1: MA TRẬN CHẤM CÔNG 1–31 NGÀY (INTERACTIVE MATRIX)                  */}
      {/* ========================================================================= */}
      {activeSubTab === 'MATRIX' && (
        <div className="bg-white rounded-[var(--radius-lg)]-[0_2px_12px_-3px_rgba(15,23,42,0.04)] border border-slate-100/80 overflow-hidden">
          <div className="overflow-x-auto relative">
            <table className="w-full text-center border-collapse text-xs select-none">
              <thead>
                <tr className="bg-slate-50/90 text-slate-600  tracking-wider text-[11px] font-semibold border-b border-slate-200">
                  {/* Cột cố định bên trái */}
                  <th className="px-2 py-2.5 text-center w-10 sticky left-0 bg-slate-50 z-20-[2px_0_5px_-2px_rgba(0,0,0,0.06)] border-r border-slate-200">
                    STT
                  </th>
                  <th className="px-3 py-2.5 text-left w-24 sticky left-10 bg-slate-50 z-20-[2px_0_5px_-2px_rgba(0,0,0,0.06)] border-r border-slate-200">
                    Mã NV
                  </th>
                  <th className="px-3 py-2.5 text-left w-44 sticky left-34 bg-slate-50 z-20-[2px_0_5px_-2px_rgba(0,0,0,0.06)] border-r border-slate-200">
                    Họ và tên
                  </th>
                  <th className="px-2.5 py-2.5 text-left w-24 sticky left-78 bg-slate-50 z-20-[2px_0_5px_-2px_rgba(0,0,0,0.06)] border-r border-slate-200">
                    Trạm / Đơn vị
                  </th>

                  {/* 1..31 Cột Ngày trong tháng */}
                  {monthDays.map(({ day, dowName, isWeekend, isSaturday }) => (
                    <th
                      key={day}
                      className={`px-1 py-1.5 w-10 min-w-9 border-r border-slate-100 ${
                        isWeekend
                          ? 'bg-rose-50/70 text-rose-600 font-bold'
                          : isSaturday
                          ? 'bg-slate-100/60 text-slate-700'
                          : 'bg-slate-50/90 text-slate-700'
                      }`}
                    >
                      <div className="text-[12px] font-mono leading-none">{day}</div>
                      <div className="text-[9.5px] mt-0.5 opacity-80 leading-none">{dowName}</div>
                    </th>
                  ))}

                  {/* Cột cố định bên phải: Tổng hợp công */}
                  <th className="px-2 py-2.5 text-right w-16 bg-slate-50 font-bold text-slate-900 border-l border-slate-200">
                    Tổng công
                  </th>
                  <th className="px-2 py-2.5 text-right w-14 bg-slate-50 font-bold text-purple-700">
                    Ca đêm
                  </th>
                  <th className="px-2 py-2.5 text-right w-16 bg-slate-50 font-bold text-amber-700">
                    Giờ OT
                  </th>
                  <th className="px-2 py-2.5 text-right w-12 bg-slate-50 font-bold text-[var(--teal)]">
                    Phép
                  </th>
                  <th className="px-2 py-2.5 text-right w-14 bg-slate-50 font-bold text-rose-600">
                    K.Lương
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-100">
                {filteredEmployees.length === 0 ? (
                  <tr>
                    <td colSpan={monthDays.length + 9} className="py-12 text-center text-slate-400">
                      Không tìm thấy nhân sự phù hợp với bộ lọc.
                    </td>
                  </tr>
                ) : (
                  filteredEmployees.map((emp, idx) => {
                    const empKey = emp.emp_code || emp.id;
                    const attSummary = calculateEmployeeAttendanceSummary(
                      periodMonth,
                      empKey,
                      systemConfig,
                      attendanceMatrices
                    );
                    const empRecords = monthData?.records?.[empKey] || {};

                    return (
                      <tr key={emp.id} className="hover:bg-slate-50/60 transition-colors">
                        {/* STT */}
                        <td className="px-2 py-2 text-center text-slate-400 font-mono text-[11px] sticky left-0 bg-white z-10 border-r border-slate-100-[2px_0_5px_-2px_rgba(0,0,0,0.06)]">
                          {idx + 1}
                        </td>

                        {/* Mã NV */}
                        <td className="px-3 py-2 text-left font-mono font-bold text-slate-800 sticky left-10 bg-white z-10 border-r border-slate-100-[2px_0_5px_-2px_rgba(0,0,0,0.06)]">
                          {emp.emp_code}
                        </td>

                        {/* Họ và tên */}
                        <td className="px-3 py-2 text-left font-bold text-slate-900 truncate sticky left-34 bg-white z-10 border-r border-slate-100-[2px_0_5px_-2px_rgba(0,0,0,0.06)]">
                          <div className="truncate">{emp.full_name}</div>
                          <div className="text-[11px] text-slate-400 font-normal truncate">
                            {emp.role_name}
                          </div>
                        </td>

                        {/* Bộ phận / Trạm */}
                        <td className="px-2.5 py-2 text-left text-slate-600 sticky left-78 bg-white z-10 border-r border-slate-100-[2px_0_5px_-2px_rgba(0,0,0,0.06)]">
                          <span className="px-1.5 py-0.5 rounded text-[11px] font-bold bg-slate-100 text-slate-700">
                            {emp.department_code}
                          </span>
                        </td>

                        {/* 1..31 Ô Chấm công */}
                        {monthDays.map(({ day, isWeekend, isSaturday }) => {
                          const cellData = empRecords[day] || {};
                          const code = cellData.code || '';
                          const otHours = Number(cellData.otHours || 0);
                          const cfg = ATTENDANCE_CODE_LABELS[code];

                          return (
                            <td
                              key={day}
                              onClick={(e) => handleCellClick(e, empKey, day)}
                              className={`p-0.5 border-r border-slate-100 transition-colors relative ${
                                canEdit ? 'cursor-pointer hover:bg-[var(--teal-soft)]/50' : ''
                              } ${isWeekend ? 'bg-rose-50/30' : isSaturday ? 'bg-slate-50/40' : ''}`}
                            >
                              <div
                                className={`w-full h-8 flex items-center justify-center rounded text-[11px] font-bold font-mono transition-all relative ${
                                  cfg ? cfg.color : 'text-slate-300'
                                }`}
                              >
                                {code ? code : isWeekend ? '-' : ''}
                                {otHours > 0 && (
                                  <span
                                    className="absolute -top-1 -right-1 px-1 rounded-[var(--radius-sm)] text-[8.5px] font-bold bg-amber-500 text-white leading-none py-0.5"
                                    title={`Tăng ca +${otHours} giờ`}
                                  >
                                    +{otHours}h
                                  </span>
                                )}
                              </div>
                            </td>
                          );
                        })}

                        {/* Cột Tổng Hợp Công */}
                        <td className="px-2 py-2 text-right font-mono font-bold text-slate-900 border-l border-slate-200 tabular-nums">
                          {attSummary.paidDays.toFixed(1)}
                        </td>
                        <td className="px-2 py-2 text-right font-mono font-bold text-purple-700 tabular-nums">
                          {attSummary.nightShiftDays > 0 ? attSummary.nightShiftDays : '-'}
                        </td>
                        <td className="px-2 py-2 text-right font-mono font-bold text-amber-700 tabular-nums">
                          {attSummary.ot150Hours + attSummary.ot200Hours + attSummary.ot300Hours > 0
                            ? (
                                attSummary.ot150Hours +
                                attSummary.ot200Hours +
                                attSummary.ot300Hours
                              ).toFixed(1)
                            : '-'}
                        </td>
                        <td className="px-2 py-2 text-right font-mono font-bold text-[var(--teal)] tabular-nums">
                          {attSummary.leaveDays > 0 ? attSummary.leaveDays : '-'}
                        </td>
                        <td className="px-2 py-2 text-right font-mono font-bold text-rose-600 tabular-nums">
                          {attSummary.unpaidDays > 0 ? attSummary.unpaidDays : '-'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Dòng Chú Giải Ký Hiệu Chấm Công */}
          <div className="p-3 bg-slate-50/80 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-bold text-slate-700">Chú giải ký hiệu:</span>
              <span className="flex items-center gap-1">
                <span className="w-5 h-4 rounded bg-emerald-100 text-emerald-800 font-bold font-mono text-[11px] flex items-center justify-center">X</span>
                <span>Đi làm (1.0)</span>
              </span>
              <span className="flex items-center gap-1">
                <span className="w-5 h-4 rounded bg-amber-100 text-amber-800 font-bold font-mono text-[11px] flex items-center justify-center">X/2</span>
                <span>Nửa ngày (0.5)</span>
              </span>
              <span className="flex items-center gap-1">
                <span className="w-5 h-4 rounded bg-teal-100 text-teal-800 font-bold font-mono text-[11px] flex items-center justify-center">C1/C2</span>
                <span>Ca trạm ngày (1.0)</span>
              </span>
              <span className="flex items-center gap-1">
                <span className="w-5 h-4 rounded bg-purple-100 text-purple-800 font-bold font-mono text-[11px] flex items-center justify-center">C3</span>
                <span>Ca đêm (1.0 + 30% phụ cấp)</span>
              </span>
              <span className="flex items-center gap-1">
                <span className="w-5 h-4 rounded bg-[var(--teal-soft)] text-[var(--teal)] font-bold font-mono text-[11px] flex items-center justify-center">P</span>
                <span>Phép năm (1.0)</span>
              </span>
              <span className="flex items-center gap-1">
                <span className="w-5 h-4 rounded bg-[var(--teal-soft)] text-[var(--teal)] font-bold font-mono text-[11px] flex items-center justify-center">L</span>
                <span>Nghỉ Lễ (1.0)</span>
              </span>
              <span className="flex items-center gap-1">
                <span className="w-5 h-4 rounded bg-rose-100 text-rose-800 font-bold font-mono text-[11px] flex items-center justify-center">K</span>
                <span>Không lương (0)</span>
              </span>
              <span className="flex items-center gap-1">
                <span className="w-5 h-4 rounded bg-orange-100 text-orange-800 font-bold font-mono text-[11px] flex items-center justify-center">BH</span>
                <span>Nghỉ BHXH (0)</span>
              </span>
            </div>
            <span className="text-slate-400 italic">
              * Bấm trực tiếp vào từng ô để đổi mã công hoặc nhập giờ tăng ca
            </span>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: BẢNG TÍNH LƯƠNG & BHXH (TỰ ĐỘNG ĐỒNG BỘ TỪ MA TRẬN)               */}
      {/* ========================================================================= */}
      {activeSubTab === 'PAYROLL' && (
        <div className="space-y-4">
          {/* Nhãn đồng bộ */}
          <div className="p-3 rounded-[var(--radius-md)] bg-[var(--teal-soft)] border border-[var(--teal)]/30/80 text-xs text-[var(--teal)] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <i className="ph ph-link text-[var(--teal)] text-base"></i>
              <span>
                <b>Đồng bộ dữ liệu trực tiếp:</b> Số ngày công, ca đêm và giờ OT tự động tính toán từ Ma trận chấm công tháng <b>{periodMonth}</b>.
              </span>
            </div>
            <span className="font-semibold text-[var(--teal)]">
              Công chuẩn: {standardWorkDays} ngày
            </span>
          </div>

          {/* 4 Thẻ KPI Tổng hợp quỹ lương */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div className="bg-white p-4 rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)]">
              <span className="text-slate-500 font-semibold">Tổng Quỹ Lương Gross (TK 334)</span>
              <p className="text-xl font-bold text-slate-900 mt-1 tabular-nums font-mono">
                {formatVND(payrollSummary.totalGross)} ₫
              </p>
              <div className="text-[11px] text-slate-500 mt-1">
                Trạm (641): <b>{formatVND(payrollSummary.stationGross)}</b> | VP (642): <b>{formatVND(payrollSummary.officeGross)}</b>
              </div>
            </div>

            <div className="bg-white p-4 rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)]">
              <span className="text-slate-500 font-semibold">Bảo Hiểm Trích Nộp (TK 338)</span>
              <p className="text-xl font-bold text-[var(--teal)] mt-1 tabular-nums font-mono">
                {formatVND(payrollSummary.employerInsurance + payrollSummary.employeeInsurance)} ₫
              </p>
              <div className="text-[11px] text-slate-500 mt-1">
                DN chịu (21.5%): <b>{formatVND(payrollSummary.employerInsurance)}</b> | NLĐ: <b>{formatVND(payrollSummary.employeeInsurance)}</b>
              </div>
            </div>

            <div className="bg-white p-4 rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)]">
              <span className="text-slate-500 font-semibold">Thuế TNCN Khấu Trừ (TK 3335)</span>
              <p className="text-xl font-bold text-amber-700 mt-1 tabular-nums font-mono">
                {formatVND(payrollSummary.totalPit)} ₫
              </p>
              <div className="text-[11px] text-slate-500 mt-1">
                Giảm trừ: <b>15,5 Tr</b> (Bản thân) | <b>6,2 Tr</b> (Phụ thuộc)
              </div>
            </div>

            <div className="bg-white p-4 rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)]">
              <span className="text-slate-500 font-semibold">Thực Lĩnh Chuyển Khoản (Net Pay)</span>
              <p className="text-xl font-bold text-emerald-700 mt-1 tabular-nums font-mono">
                {formatVND(payrollSummary.totalNetPay)} ₫
              </p>
              <div className="text-[11px] text-slate-500 mt-1">
                Tổng cộng: <b>{payrollSummary.employeeCount} CBNV</b>
              </div>
            </div>
          </div>

          {/* Bảng Chi Tiết Bảng Lương */}
          <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50/90 text-slate-600 text-xs  tracking-wider font-semibold border-b border-slate-200">
                    <th className="px-3 py-3">Mã & Họ Tên</th>
                    <th className="px-3 py-3">Chức Danh / Bộ Phận</th>
                    <th className="px-3 py-3 text-right">Lương CB (HĐ)</th>
                    <th className="px-3 py-3 text-center">Công / Ca đêm</th>
                    <th className="px-3 py-3 text-right">Lương Thời Gian</th>
                    <th className="px-3 py-3 text-right">Tiền Tăng Ca OT</th>
                    <th className="px-3 py-3 text-right">Khoán Lít (Vòi)</th>
                    <th className="px-3 py-3 text-right">Phụ Cấp</th>
                    <th className="px-3 py-3 text-right bg-teal-50/40">Tổng Thu Nhập</th>
                    <th className="px-3 py-3 text-right">BHXH (10.5%)</th>
                    <th className="px-2 py-3 text-center w-16">Người PT</th>
                    <th className="px-3 py-3 text-right">Thuế TNCN (3335)</th>
                    <th className="px-3 py-3 text-right">Trừ Bồi Thường (1388)</th>
                    <th className="px-3 py-3 text-right bg-emerald-50/40">Thực Lĩnh</th>
                    <th className="px-2 py-3 text-center w-24">Phiếu Lương</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {payrollDetails.map((emp) => (
                    <tr key={emp.id} className="hover:bg-slate-50/60 transition-colors">
                      <td className="px-3 py-3">
                        <div className="font-bold text-slate-900">{emp.full_name}</div>
                        <div className="font-mono text-[11px] text-slate-400">{emp.emp_code}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 font-mono">
                          <span>
                            TK:{' '}
                            {revealedPiiMap[emp.emp_code || emp.id]
                              ? emp.bank_info || 'Tiền mặt'
                              : maskBankAccount(emp.bank_info || '')}
                          </span>
                          {(emp.cccd || emp.cccd_no) && (
                            <span>
                              • CCCD:{' '}
                              {revealedPiiMap[emp.emp_code || emp.id]
                                ? emp.cccd || emp.cccd_no
                                : maskCCCD(emp.cccd || emp.cccd_no)}
                            </span>
                          )}
                          {(emp.tax_code || emp.mst) && (
                            <span>
                              • MST:{' '}
                              {revealedPiiMap[emp.emp_code || emp.id]
                                ? emp.tax_code || emp.mst
                                : maskTaxCode(emp.tax_code || emp.mst)}
                            </span>
                          )}
                          {isDirectorOrAccountant && (
                            <button
                              type="button"
                              onClick={() => handleToggleRevealPii(emp)}
                              className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-teal-50 text-teal-700 font-sans font-semibold border border-slate-200 cursor-pointer"
                            >
                              {revealedPiiMap[emp.emp_code || emp.id] ? 'Ẩn' : 'Hiện'}
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div className="font-medium text-slate-800">{emp.role_name}</div>
                        <span className="inline-block px-1.5 py-0.5 rounded text-[11px] font-bold bg-slate-100 text-slate-600">
                          TK {emp.expense_account} • {emp.department_code}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums font-mono font-semibold text-slate-800">
                        {formatVND(emp.base_salary)}
                      </td>
                      <td className="px-3 py-3 text-center tabular-nums font-mono">
                        <span className="text-slate-900 font-bold">{emp.attSummary.paidDays.toFixed(1)} công</span>
                        {emp.attSummary.nightShiftDays > 0 && (
                          <span className="text-purple-700 font-bold ml-1">+{emp.attSummary.nightShiftDays} đêm</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums font-mono font-medium text-slate-700">
                        {formatVND(emp.timeSalary)}
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums font-mono font-medium text-amber-700">
                        {emp.otSalary > 0 ? (
                          <div>
                            <div>+{formatVND(emp.otSalary)}</div>
                            <div className="text-[11px] text-slate-400">
                              {(emp.attSummary.ot150Hours + emp.attSummary.ot200Hours + emp.attSummary.ot300Hours).toFixed(1)}h
                            </div>
                          </div>
                        ) : (
                          '-'
                        )}
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums font-mono">
                        {emp.station_liters > 0 ? (
                          <div>
                            <div className="font-bold text-teal-700">+{formatVND(emp.commissionSalary)}</div>
                            <div className="text-[11px] text-slate-400">
                              {emp.station_liters.toLocaleString('vi-VN')}L x {emp.commission_per_liter}đ
                            </div>
                          </div>
                        ) : (
                          '-'
                        )}
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums font-mono text-slate-600">
                        {emp.hazard_meal_allowance > 0 ? formatVND(emp.hazard_meal_allowance) : '-'}
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-slate-900 bg-slate-50/50">
                        {formatVND(emp.grossSalary)}
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums font-mono font-semibold text-rose-600">
                        -{formatVND(emp.employeeInsurance)}
                      </td>
                      <td className="px-2 py-3 text-center tabular-nums font-mono">
                        {canEdit ? (
                          <input
                            type="number"
                            min="0"
                            max="10"
                            value={emp.dependents_count || 0}
                            onChange={(e) =>
                              updatePayrollEmployee(
                                emp.id,
                                'dependents_count',
                                Math.max(0, parseInt(e.target.value || 0, 10))
                              )
                            }
                            className="w-12 px-1 py-0.5 bg-slate-50 border border-slate-200 rounded text-center font-bold text-slate-800 text-xs focus:ring-1 focus:ring-brand-500"
                            title={`Số người phụ thuộc giảm trừ gia cảnh (${formatVND(dependentDeduction)} đ/người)`}
                          />
                        ) : (
                          <span className="font-bold text-slate-700">{emp.dependents_count || 0}</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums font-mono text-amber-700 font-semibold">
                        {emp.pitTax > 0 ? `-${formatVND(emp.pitTax)}` : '0'}
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums font-mono">
                        {canEdit ? (
                          <CurrencyInput
                            min={0}
                            value={emp.compensation_deduction || 0}
                            onChange={(val) =>
                              updatePayrollEmployee(
                                emp.id,
                                'compensation_deduction',
                                Math.max(0, Math.round(val))
                              )
                            }
                            placeholder="0"
                            className="w-24 px-1.5 py-0.5 bg-rose-50/40 border border-rose-200 rounded font-semibold text-rose-700 text-xs focus:ring-1 focus:ring-rose-500"
                            title="Khấu trừ bồi thường hao hụt vượt trần / hụt két ca (TK 1388)"
                          />
                        ) : (
                          <span className={emp.compensation_deduction > 0 ? 'text-rose-700 font-semibold' : 'text-slate-400'}>
                            {emp.compensation_deduction > 0 ? `-${formatVND(emp.compensation_deduction)}` : '-'}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-emerald-700 text-sm bg-emerald-50/20">
                        {formatVND(emp.netPay)} ₫
                      </td>
                      <td className="px-2 py-3 text-center whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setSelectedPayslipEmp(emp)}
                          className="px-2.5 py-1.5 bg-[var(--teal-soft)] hover:bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30/80 rounded-lg text-xs font-bold flex items-center gap-1 mx-auto transition-colors"
                          title="Xem & In Phiếu lương cá nhân (Payslip)"
                        >
                          <i className="ph ph-receipt text-xs"></i>
                          <span>Phiếu lương</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                  {/* Dòng Tổng cộng */}
                  <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-900">
                    <td colSpan={2} className="px-3 py-3  tracking-wider text-xs">
                      TỔNG CỘNG ({payrollDetails.length} NHÂN SỰ)
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-slate-800">
                      {formatVND(payrollDetails.reduce((s, e) => s + Number(e.base_salary || 0), 0))}
                    </td>
                    <td className="px-3 py-3 text-center">-</td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-slate-800">
                      {formatVND(payrollDetails.reduce((s, e) => s + e.timeSalary, 0))}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-amber-800">
                      +{formatVND(payrollSummary.totalOtSalary)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-teal-800">
                      +{formatVND(payrollDetails.reduce((s, e) => s + e.commissionSalary, 0))}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-slate-800">
                      {formatVND(payrollDetails.reduce((s, e) => s + Number(e.hazard_meal_allowance || 0), 0))}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-slate-900">
                      {formatVND(payrollSummary.totalGross)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-rose-700">
                      -{formatVND(payrollSummary.employeeInsurance)}
                    </td>
                    <td className="px-2 py-3 text-center tabular-nums font-mono font-bold text-slate-700">
                      {payrollDetails.reduce((s, e) => s + Number(e.dependents_count || 0), 0)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-amber-700">
                      -{formatVND(payrollSummary.totalPit)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-rose-700">
                      {payrollSummary.totalComp > 0 ? `-${formatVND(payrollSummary.totalComp)}` : '-'}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums font-mono font-bold text-emerald-800 text-sm">
                      {formatVND(payrollSummary.totalNetPay)} ₫
                    </td>
                    <td className="px-2 py-3 text-center">-</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 3: MẪU IN BẢNG CHẤM CÔNG A4 NGANG (LANDSCAPE)                         */}
      {/* ========================================================================= */}
      {activeSubTab === 'PRINT' && (
        <div className="space-y-4">
          {/* Thanh công cụ xem trước in */}
          <div className="flex items-center justify-between p-3 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs print:hidden">
            <span className="font-semibold text-slate-700">
              Khổ giấy: <b>A4 Ngang (Landscape)</b> • Căn lề chuẩn: <b>10mm</b> • Tự động lặp lại tiêu đề
            </span>
            <button
              type="button"
              onClick={() => window.print()}
              className="px-4 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-[var(--radius-md)] font-bold flex items-center gap-1.5 transition-all"
            >
              <i className="ph ph-printer text-base"></i>
              <span>In Bảng Chấm Công (A4 Ngang)</span>
            </button>
          </div>

          {/* Khung tài liệu in chuẩn A4 ngang */}
          <div
            id="printable-attendance-sheet"
            className="bg-white border border-slate-200 rounded-xl p-8 text-black legal-document text-[11px] leading-snug print: print:border-none print:p-0 print:m-0 print:rounded-none"
            style={{
              WebkitPrintColorAdjust: 'exact',
              printColorAdjust: 'exact',
            }}
          >
            {/* Header Doanh nghiệp & Mẫu biểu */}
            <PrintCompanyHeader
              voucherCode="Mẫu số 01a - LĐTL"
              legalRef="Ban hành kèm theo Thông tư 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính"
              scope={stationFilter === 'ALL' ? 'Toàn công ty' : stationFilter}
              className="mb-4"
            />

            {/* Tiêu đề chính */}
            <div className="text-center space-y-1 mb-4">
              <h2 className="text-[14pt] font-bold uppercase text-black">
                BẢNG CHẤM CÔNG THÁNG {monthStr} NĂM {yearStr}
              </h2>
              <p className="italic text-[10pt] text-black">
                (Đơn vị: {stationFilter === 'ALL' ? (systemConfig?.companyLegal?.companyName || 'Toàn Doanh Nghiệp') : stationFilter} - Số ngày công chuẩn: {standardWorkDays} ngày)
              </p>
            </div>

            {/* Bảng in chi tiết */}
            <table className="w-full text-center border-collapse text-[9.5pt] border border-black mb-6">
              <thead>
                <tr className="font-bold border-b border-black bg-slate-100 text-black">
                  <th className="p-1 border-r border-black w-8">STT</th>
                  <th className="p-1 border-r border-black w-16">Mã NV</th>
                  <th className="p-1 border-r border-black text-left w-36">Họ và tên</th>
                  <th className="p-1 border-r border-black text-left w-20">Trạm</th>
                  {monthDays.map(({ day, dowName }) => (
                    <th key={day} className="p-0.5 border-r border-black w-6 text-[8.5pt]">
                      <div>{day}</div>
                      <div className="text-[7.5pt] font-normal">{dowName}</div>
                    </th>
                  ))}
                  <th className="p-1 border-r border-black w-10">Tổng công</th>
                  <th className="p-1 border-r border-black w-8">Đêm</th>
                  <th className="p-1 border-r border-black w-8">OT</th>
                  <th className="p-1 border-r border-black w-8">Phép</th>
                  <th className="p-1 w-20">Ký nhận</th>
                </tr>
              </thead>
              <tbody>
                {filteredEmployees.map((emp, idx) => {
                  const empKey = emp.emp_code || emp.id;
                  const attSummary = calculateEmployeeAttendanceSummary(
                    periodMonth,
                    empKey,
                    systemConfig,
                    attendanceMatrices
                  );
                  const empRecords = monthData?.records?.[empKey] || {};

                  return (
                    <tr key={emp.id} className="border-b border-black break-inside-avoid">
                      <td className="p-1 border-r border-black font-mono">{idx + 1}</td>
                      <td className="p-1 border-r border-black font-mono font-bold">{emp.emp_code}</td>
                      <td className="p-1 border-r border-black text-left font-bold truncate">
                        {emp.full_name}
                      </td>
                      <td className="p-1 border-r border-black text-left">{emp.department_code}</td>
                      {monthDays.map(({ day, isWeekend }) => {
                        const cell = empRecords[day] || {};
                        return (
                          <td
                            key={day}
                            className={`p-0.5 border-r border-black font-mono font-bold text-[8.5pt] ${
                              isWeekend ? 'bg-slate-50' : ''
                            }`}
                          >
                            {cell.code || (isWeekend ? '-' : '')}
                          </td>
                        );
                      })}
                      <td className="p-1 border-r border-black font-bold font-mono">
                        {attSummary.paidDays.toFixed(1)}
                      </td>
                      <td className="p-1 border-r border-black font-mono">
                        {attSummary.nightShiftDays > 0 ? attSummary.nightShiftDays : ''}
                      </td>
                      <td className="p-1 border-r border-black font-mono">
                        {attSummary.ot150Hours + attSummary.ot200Hours + attSummary.ot300Hours > 0
                          ? (
                              attSummary.ot150Hours +
                              attSummary.ot200Hours +
                              attSummary.ot300Hours
                            ).toFixed(1)
                          : ''}
                      </td>
                      <td className="p-1 border-r border-black font-mono">
                        {attSummary.leaveDays > 0 ? attSummary.leaveDays : ''}
                      </td>
                      <td className="p-1"></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {/* Khối 4 Chữ ký cuối trang */}
            <div className="grid grid-cols-4 gap-4 text-center mt-6 break-inside-avoid">
              <div>
                <p className="font-bold uppercase text-[9.5pt]">NGƯỜI LẬP BIỂU</p>
                <p className="text-[8.5pt] italic text-slate-600">(Ký, ghi rõ họ tên)</p>
                <div className="h-20" />
              </div>

              <div>
                <p className="font-bold uppercase text-[9.5pt]">KẾ TOÁN TRƯỞNG</p>
                <p className="text-[8.5pt] italic text-slate-600">(Ký, ghi rõ họ tên)</p>
                <div className="h-20" />
              </div>

              <div>
                <p className="font-bold uppercase text-[9.5pt]">CỬA HÀNG TRƯỞNG</p>
                <p className="text-[8.5pt] italic text-slate-600">(Ký, ghi rõ họ tên)</p>
                <div className="h-20" />
              </div>

              <div>
                <p className="font-bold uppercase text-[9.5pt]">GIÁM ĐỐC DUYỆT</p>
                <p className="text-[8.5pt] italic text-slate-600">(Ký, ghi rõ họ tên, đóng dấu)</p>
                <div className="h-20" />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* POPOVER CHỈNH SỬA TỪNG Ô CHẤM CÔNG (QUICK CODE PICKER)                    */}
      {/* ========================================================================= */}
      {editingCell && (
        <div
          ref={popoverRef}
          style={{
            position: 'fixed',
            top: Math.min(window.innerHeight - 260, Math.max(10, editingCell.rect.bottom + 6)),
            left: Math.min(window.innerWidth - 300, Math.max(10, editingCell.rect.left - 60)),
          }}
          className="z-50 bg-white rounded-2xl border border-slate-200 p-3.5 w-72 space-y-3 animate-in fade-in zoom-in-95 text-xs"
        >
          <div className="flex items-center justify-between pb-2 border-b border-slate-100">
            <span className="font-bold text-slate-800">
              Chấm công: Ngày {editingCell.day}/{monthStr} ({editingCell.empKey})
            </span>
            <button
              type="button"
              onClick={() => setEditingCell(null)}
              className="text-slate-400 hover:text-slate-600"
            >
              <i className="ph ph-x"></i>
            </button>
          </div>

          {/* 9 Nút chọn nhanh ký hiệu */}
          <div className="grid grid-cols-3 gap-1.5">
            {Object.entries(ATTENDANCE_CODE_LABELS).map(([c, info]) => (
              <button
                key={c}
                type="button"
                onClick={() => {
                  setEditingCell((prev) => ({ ...prev, code: c }));
                  handleSaveCell(c);
                }}
                className={`py-1.5 px-2 rounded-lg font-bold font-mono text-[11px] border transition-all text-center ${
                  editingCell.code === c
                    ? 'ring-2 ring-brand-500 ' + info.color
                    : info.color + ' opacity-90 hover:opacity-100'
                }`}
                title={info.label}
              >
                {c}
              </button>
            ))}
          </div>

          {/* Ô nhập giờ tăng ca (OT) */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-slate-600">
              <span>Giờ tăng ca (OT):</span>
              <span className="font-mono font-bold text-amber-700">
                {editingCell.otHours > 0 ? `+${editingCell.otHours} giờ` : 'Không có'}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {[0.5, 1, 1.5, 2, 3].map((val) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setEditingCell((prev) => ({ ...prev, otHours: val }))}
                  className={`px-2 py-1 rounded font-mono text-[11px] font-bold border transition-all ${
                    Number(editingCell.otHours) === val
                      ? 'bg-amber-500 text-white border-amber-600'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  +{val}h
                </button>
              ))}
              <input
                type="number"
                step="0.5"
                min="0"
                max="12"
                inputMode="decimal"
                value={editingCell.otHours || ''}
                placeholder="Khác"
                onChange={(e) =>
                  setEditingCell((prev) => ({ ...prev, otHours: parseFloat(e.target.value) || 0 }))
                }
                className="w-14 px-1.5 py-1 bg-white border border-slate-200 rounded text-center font-mono font-bold text-slate-800"
              />
            </div>
          </div>

          {/* Ghi chú */}
          <input
            type="text"
            placeholder="Ghi chú thêm (tùy chọn)..."
            value={editingCell.note}
            onChange={(e) => setEditingCell((prev) => ({ ...prev, note: e.target.value }))}
            className="w-full px-2.5 py-1 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-800 outline-none focus:ring-1 focus:ring-brand-500"
          />

          {/* Nút Xóa trắng / Lưu */}
          <div className="flex items-center justify-between pt-1">
            <button
              type="button"
              onClick={() => handleSaveCell('')}
              className="text-rose-600 hover:text-rose-800 font-bold text-[11px] flex items-center gap-0.5"
            >
              <i className="ph ph-trash"></i> Xóa ô
            </button>
            <button
              type="button"
              onClick={() => handleSaveCell()}
              className="px-3 py-1 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-lg font-bold text-xs"
            >
              Áp dụng
            </button>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL MỞ KHÓA BẢNG CÔNG THÁNG (BẮT BUỘC NHẬP LÝ DO - AUDIT LOGS)           */}
      {/* ========================================================================= */}
      {isUnlockModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
          <div className="bg-white rounded-2xl border border-slate-100 max-w-md w-full p-6 space-y-4 animate-in fade-in zoom-in-95">
            <div className="flex items-center gap-2.5 text-amber-700">
              <div className="w-10 h-10 rounded-[var(--radius-md)] bg-amber-50 flex items-center justify-center text-xl">
                <i className="ph ph-lock-simple-open"></i>
              </div>
              <div>
                <h3 className="font-bold text-slate-900 text-sm">
                  Mở Khóa Sửa Bảng Công Tháng {periodMonth}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Thao tác sẽ được lưu vết vào Nhật ký kiểm toán (Audit Logs)
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">
                Lý do mở khóa <span className="text-rose-600">*</span>:
              </label>
              <textarea
                rows={3}
                placeholder="Nhập lý do chi tiết (VD: Điều chỉnh ca trực cho Trạm 01 do nhân viên đổi ca đột xuất...)"
                value={unlockReason}
                onChange={(e) => {
                  setUnlockReason(e.target.value);
                  setUnlockError('');
                }}
                className="w-full p-3 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-500 resize-none"
              />
              {unlockError && (
                <p className="text-[11px] text-rose-600 font-semibold">{unlockError}</p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setIsUnlockModalOpen(false);
                  setUnlockReason('');
                  setUnlockError('');
                }}
                className="px-4 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-[var(--radius-md)] text-xs font-semibold transition-colors"
              >
                Hủy Bỏ
              </button>
              <button
                type="button"
                onClick={handleConfirmUnlock}
                className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-[var(--radius-md)] text-xs font-bold transition-all"
              >
                Xác Nhận Mở Khóa
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL PHIẾU LƯƠNG CÁ NHÂN (PAYSLIP - NOTE 4 & TT 99)                      */}
      {/* ========================================================================= */}
      {selectedPayslipEmp && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 p-4 sm:p-6 flex items-center justify-center">
          <div className="bg-white rounded-[var(--radius-lg)] border border-slate-200 max-w-2xl w-full max-h-[92vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95">
            {/* Top Toolbar */}
            <div className="flex items-center justify-between p-4 border-b border-slate-200 bg-slate-50 print:hidden">
              <div className="flex items-center gap-2">
                <i className="ph ph-receipt text-[var(--teal)] text-lg"></i>
                <h3 className="font-bold text-slate-900 text-sm">
                  Phiếu Lương Cá Nhân — {selectedPayslipEmp.full_name}
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-3 py-1.5 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors"
                  title="In phiếu lương khổ A4 / A5"
                >
                  <i className="ph ph-printer text-sm"></i>
                  <span>In Phiếu (A4/A5)</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleCopyZaloPayslip(selectedPayslipEmp)}
                  className="px-3 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors"
                  title="Sao chép nội dung chuẩn để dán vào Zalo"
                >
                  <i className="ph ph-chats-circle text-sm"></i>
                  <span>Copy Zalo</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedPayslipEmp(null)}
                  className="px-3 py-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-lg text-xs font-semibold transition-colors"
                >
                  Đóng
                </button>
              </div>
            </div>

            {/* Thông báo copy Zalo */}
            {payslipCopiedToast && (
              <div className="p-2.5 bg-teal-50 border-b border-teal-200 text-teal-800 text-xs font-semibold flex items-center gap-2 print:hidden animate-in fade-in">
                <i className="ph ph-check-circle text-teal-600 text-base"></i>
                <span>✓ Đã sao chép nội dung phiếu lương! Bạn có thể mở Zalo và dán (Ctrl+V) gửi ngay cho nhân viên.</span>
              </div>
            )}

            {/* Printable Content */}
            <div className="overflow-y-auto p-6 sm:p-8 text-black text-xs leading-normal print:p-0 print:m-0 print:border-none print: bg-white">
              <PrintCompanyHeader
                voucherCode="Mẫu số 02 - LĐTL"
                legalRef="Ban hành kèm theo TT 99/2025/TT-BTC & Bộ luật Lao động"
                scope={selectedPayslipEmp.department_code}
                className="mb-4"
              />

              <div className="text-center space-y-1 mb-5">
                <h2 className="text-[13pt] font-bold uppercase text-black">
                  PHIẾU THANH TOÁN TIỀN LƯƠNG & KHẤU TRỪ
                </h2>
                <p className="text-[10pt] font-semibold text-slate-700">
                  Tháng {periodMonth.split('-')[1]} năm {periodMonth.split('-')[0]}
                </p>
              </div>

              {/* Thông tin nhân viên */}
              <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 p-3.5 bg-slate-50 border border-slate-200 rounded-xl mb-4 text-[10pt]">
                <div>
                  <span className="text-slate-500">Họ và tên:</span>{' '}
                  <b className="text-slate-900">{selectedPayslipEmp.full_name}</b>
                </div>
                <div>
                  <span className="text-slate-500">Mã nhân viên:</span>{' '}
                  <span className="font-mono font-bold text-slate-800">{selectedPayslipEmp.emp_code}</span>
                </div>
                <div>
                  <span className="text-slate-500">Chức vụ:</span>{' '}
                  <span className="font-medium text-slate-900">{selectedPayslipEmp.role_name}</span>
                </div>
                <div>
                  <span className="text-slate-500">Bộ phận / Trạm:</span>{' '}
                  <span className="font-medium text-slate-900">{selectedPayslipEmp.department_code}</span>
                </div>
                <div className="col-span-2 flex flex-wrap items-center gap-2">
                  <span className="text-slate-500">Tài khoản nhận lương:</span>{' '}
                  <span className="font-mono font-semibold text-slate-800">
                    {revealedPiiMap[selectedPayslipEmp.emp_code || selectedPayslipEmp.id]
                      ? selectedPayslipEmp.bank_info || 'Nhận tiền mặt'
                      : maskBankAccount(selectedPayslipEmp.bank_info || '')}
                  </span>
                  {(selectedPayslipEmp.cccd || selectedPayslipEmp.cccd_no) && (
                    <span className="text-[11px] font-mono text-slate-600">
                      • CCCD:{' '}
                      {revealedPiiMap[selectedPayslipEmp.emp_code || selectedPayslipEmp.id]
                        ? selectedPayslipEmp.cccd || selectedPayslipEmp.cccd_no
                        : maskCCCD(selectedPayslipEmp.cccd || selectedPayslipEmp.cccd_no)}
                    </span>
                  )}
                  {(selectedPayslipEmp.tax_code || selectedPayslipEmp.mst) && (
                    <span className="text-[11px] font-mono text-slate-600">
                      • MST:{' '}
                      {revealedPiiMap[selectedPayslipEmp.emp_code || selectedPayslipEmp.id]
                        ? selectedPayslipEmp.tax_code || selectedPayslipEmp.mst
                        : maskTaxCode(selectedPayslipEmp.tax_code || selectedPayslipEmp.mst)}
                    </span>
                  )}
                  {isDirectorOrAccountant && (
                    <button
                      type="button"
                      onClick={() => handleToggleRevealPii(selectedPayslipEmp)}
                      className="px-2 py-0.5 rounded bg-white border border-slate-300 text-[11px] font-bold text-teal-700 hover:bg-teal-50 print:hidden"
                    >
                      {revealedPiiMap[selectedPayslipEmp.emp_code || selectedPayslipEmp.id] ? 'Ẩn PII' : 'Hiện'}
                    </button>
                  )}
                </div>
                <div className="col-span-2 text-[9pt] text-slate-500">
                  Giảm trừ gia cảnh: <b>{formatVND(personalDeduction)} đ</b> (Bản thân) • <b>{selectedPayslipEmp.dependents_count || 0}</b> người phụ thuộc (<b>{formatVND((selectedPayslipEmp.dependents_count || 0) * dependentDeduction)} đ</b>)
                </div>
              </div>

              {/* Bảng chi tiết lương */}
              <table className="w-full text-left border-collapse border border-black text-[9.5pt] mb-4">
                <thead>
                  <tr className="bg-slate-100 font-bold border-b border-black text-center">
                    <th className="p-2 border-r border-black w-10">STT</th>
                    <th className="p-2 border-r border-black">Khoản Mục Thu Nhập & Khấu Trừ</th>
                    <th className="p-2 border-r border-black w-24 text-center">Số Lượng / Tỷ Lệ</th>
                    <th className="p-2 text-right w-36">Số Tiền (VNĐ)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black">
                  {/* PHẦN I: THU NHẬP */}
                  <tr className="bg-slate-50 font-bold">
                    <td className="p-1.5 text-center border-r border-black">I</td>
                    <td className="p-1.5 border-r border-black uppercase" colSpan={2}>
                      CÁC KHOẢN THU NHẬP (CỘNG)
                    </td>
                    <td className="p-1.5 text-right font-mono font-bold text-slate-900">
                      {formatVND(selectedPayslipEmp.grossSalary)}
                    </td>
                  </tr>
                  <tr>
                    <td className="p-1.5 text-center border-r border-black">1</td>
                    <td className="p-1.5 pl-4 border-r border-black">Lương thời gian theo ngày công</td>
                    <td className="p-1.5 text-center font-mono border-r border-black">
                      {(selectedPayslipEmp.attSummary?.paidDays || 0).toFixed(1)} công
                    </td>
                    <td className="p-1.5 text-right font-mono">{formatVND(selectedPayslipEmp.timeSalary)}</td>
                  </tr>
                  {selectedPayslipEmp.nightShiftAllowance > 0 && (
                    <tr>
                      <td className="p-1.5 text-center border-r border-black">2</td>
                      <td className="p-1.5 pl-4 border-r border-black">Phụ cấp làm ca đêm (30%)</td>
                      <td className="p-1.5 text-center font-mono border-r border-black">
                        {selectedPayslipEmp.attSummary?.nightShiftDays || 0} ca
                      </td>
                      <td className="p-1.5 text-right font-mono">{formatVND(selectedPayslipEmp.nightShiftAllowance)}</td>
                    </tr>
                  )}
                  {selectedPayslipEmp.otSalary > 0 && (
                    <tr>
                      <td className="p-1.5 text-center border-r border-black">3</td>
                      <td className="p-1.5 pl-4 border-r border-black">Tiền làm thêm giờ (OT)</td>
                      <td className="p-1.5 text-center font-mono border-r border-black">OT</td>
                      <td className="p-1.5 text-right font-mono">{formatVND(selectedPayslipEmp.otSalary)}</td>
                    </tr>
                  )}
                  {selectedPayslipEmp.commissionSalary > 0 && (
                    <tr>
                      <td className="p-1.5 text-center border-r border-black">4</td>
                      <td className="p-1.5 pl-4 border-r border-black">Khoán sản lượng bán lẻ vòi bơm</td>
                      <td className="p-1.5 text-center font-mono border-r border-black">
                        {Number(selectedPayslipEmp.station_liters || 0).toLocaleString('vi-VN')} L
                      </td>
                      <td className="p-1.5 text-right font-mono">{formatVND(selectedPayslipEmp.commissionSalary)}</td>
                    </tr>
                  )}
                  {selectedPayslipEmp.hazard_meal_allowance > 0 && (
                    <tr>
                      <td className="p-1.5 text-center border-r border-black">5</td>
                      <td className="p-1.5 pl-4 border-r border-black">Phụ cấp độc hại & cơm ca</td>
                      <td className="p-1.5 text-center font-mono border-r border-black">Khoán</td>
                      <td className="p-1.5 text-right font-mono">{formatVND(selectedPayslipEmp.hazard_meal_allowance)}</td>
                    </tr>
                  )}

                  {/* PHẦN II: KHẤU TRỪ */}
                  <tr className="bg-slate-50 font-bold">
                    <td className="p-1.5 text-center border-r border-black">II</td>
                    <td className="p-1.5 border-r border-black uppercase" colSpan={2}>
                      CÁC KHOẢN KHẤU TRỪ (TRỪ)
                    </td>
                    <td className="p-1.5 text-right font-mono font-bold text-rose-700">
                      -{formatVND(
                        selectedPayslipEmp.employeeInsurance +
                          selectedPayslipEmp.pitTax +
                          Number(selectedPayslipEmp.compensation_deduction || 0) +
                          Number(selectedPayslipEmp.salary_advance || 0)
                      )}
                    </td>
                  </tr>
                  <tr>
                    <td className="p-1.5 text-center border-r border-black">1</td>
                    <td className="p-1.5 pl-4 border-r border-black">Trích đóng BHXH, BHYT, BHTN NLĐ</td>
                    <td className="p-1.5 text-center font-mono border-r border-black">10.5%</td>
                    <td className="p-1.5 text-right font-mono text-rose-700">-{formatVND(selectedPayslipEmp.employeeInsurance)}</td>
                  </tr>
                  <tr>
                    <td className="p-1.5 text-center border-r border-black">2</td>
                    <td className="p-1.5 pl-4 border-r border-black">Thuế thu nhập cá nhân (TK 3335)</td>
                    <td className="p-1.5 text-center font-mono border-r border-black">Biểu lũy tiến</td>
                    <td className="p-1.5 text-right font-mono text-amber-700">
                      {selectedPayslipEmp.pitTax > 0 ? `-${formatVND(selectedPayslipEmp.pitTax)}` : '0'}
                    </td>
                  </tr>
                  {Number(selectedPayslipEmp.compensation_deduction || 0) > 0 && (
                    <tr>
                      <td className="p-1.5 text-center border-r border-black">3</td>
                      <td className="p-1.5 pl-4 border-r border-black">Khấu trừ bồi thường hao hụt/hụt két (TK 1388)</td>
                      <td className="p-1.5 text-center font-mono border-r border-black">Quyết định</td>
                      <td className="p-1.5 text-right font-mono text-rose-700">
                        -{formatVND(selectedPayslipEmp.compensation_deduction)}
                      </td>
                    </tr>
                  )}
                  {Number(selectedPayslipEmp.salary_advance || 0) > 0 && (
                    <tr>
                      <td className="p-1.5 text-center border-r border-black">4</td>
                      <td className="p-1.5 pl-4 border-r border-black">Tạm ứng tiền lương trong kỳ (TK 141)</td>
                      <td className="p-1.5 text-center font-mono border-r border-black">Đã chi</td>
                      <td className="p-1.5 text-right font-mono text-rose-700">
                        -{formatVND(selectedPayslipEmp.salary_advance)}
                      </td>
                    </tr>
                  )}

                  {/* PHẦN III: THỰC LĨNH */}
                  <tr className="bg-emerald-50 font-bold border-t-2 border-black text-emerald-950">
                    <td className="p-2 text-center border-r border-black">III</td>
                    <td className="p-2 border-r border-black uppercase text-[10.5pt]" colSpan={2}>
                      THỰC LĨNH CHUYỂN KHOẢN (NET PAY)
                    </td>
                    <td className="p-2 text-right font-mono text-[11pt] text-emerald-800">
                      {formatVND(selectedPayslipEmp.netPay)} ₫
                    </td>
                  </tr>
                </tbody>
              </table>

              {/* Bằng chữ */}
              <div className="mb-6 p-2 bg-slate-50 border border-slate-200 rounded text-[9.5pt]">
                <span>Số tiền bằng chữ: </span>
                <i className="font-semibold text-slate-800">{numberToVietnameseWords(selectedPayslipEmp.netPay)}</i>
              </div>

              {/* Chữ ký 3 bên */}
              <div className="grid grid-cols-3 gap-4 text-center mt-6 pt-2 break-inside-avoid">
                <div className="space-y-1">
                  <p className="font-bold uppercase text-[9.5pt]">NGƯỜI LẬP BIỂU</p>
                  <p className="text-[8.5pt] italic text-slate-600">(Ký, ghi rõ họ tên)</p>
                  <div className="h-20" />
                </div>
                <div className="space-y-1">
                  <p className="font-bold uppercase text-[9.5pt]">KẾ TOÁN TRƯỞNG</p>
                  <p className="text-[8.5pt] italic text-slate-600">(Ký, ghi rõ họ tên)</p>
                  <div className="h-20" />
                </div>
                <div className="space-y-1">
                  <p className="font-bold uppercase text-[9.5pt]">NGƯỜI LAO ĐỘNG</p>
                  <p className="text-[8.5pt] italic text-slate-600">(Ký, ghi rõ họ tên)</p>
                  <div className="h-20" />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL IMPORT FILE CHẤM CÔNG EXCEL / CSV / MÁY CHẤM CÔNG                   */}
      {/* ========================================================================= */}
      {confirmDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#12232B]/40 p-4 print:hidden">
          <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] max-w-md w-full border border-[var(--line)] overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--line)] flex items-center justify-between gap-2">
              <h3 className="text-[15px] font-semibold text-[var(--ink)]">{confirmDialog.title}</h3>
              <button
                type="button"
                onClick={() => setConfirmDialog(null)}
                className="w-8 h-8 rounded-[var(--radius-sm)] text-[var(--ink-2)] hover:bg-[var(--surface-muted)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-base" />
              </button>
            </div>
            <div className="p-5 text-xs text-[var(--ink-2)] leading-relaxed">
              {confirmDialog.message}
            </div>
            <div className="px-5 py-3.5 bg-[var(--surface-muted)] border-t border-[var(--line)] flex justify-end gap-2">
              <Button type="button" variant="secondary" size="lg" onClick={() => setConfirmDialog(null)}>
                Hủy
              </Button>
              <Button
                type="button"
                variant={confirmDialog.tone === 'danger' ? 'danger' : 'primary'}
                size="lg"
                onClick={confirmDialog.onConfirm}
              >
                {confirmDialog.confirmLabel || 'Xác nhận'}
              </Button>
            </div>
          </div>
        </div>
      )}

      <AttendanceImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        monthKey={periodMonth}
        employees={filteredEmployees}
        shiftsConfig={systemConfig?.workSchedule?.shifts || []}
        onConfirmImport={handleConfirmImport}
      />

      {isDirectorOrAccountant && (
        <PayrollPayslipPrint
          isOpen={isPayslipPrintOpen}
          onClose={() => setIsPayslipPrintOpen(false)}
          records={bulkPayslipRecords}
          periodMonth={periodMonth}
          systemConfig={systemConfig}
          enableUnionFee={Boolean(systemConfig?.extra_config?.payroll_policy?.enable_union_fee)}
          onLogPrintAudit={logAuditEvent}
        />
      )}
    </div>
  );
}