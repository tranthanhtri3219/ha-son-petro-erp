import React, { useState, useMemo } from 'react';
import * as XLSX from 'xlsx';
import { Badge, Button } from './ui/IndustrialUI';
import {
  DEFAULT_PAYROLL_POLICY_2026,
  resolvePayrollPolicy,
  calculateEmployeePayroll2026,
  calculateStationVolumeBonus,
  suggestEmployeeExpenseAccount,
  upsertEmployeeBasicAndSensitive,
} from '../services/hrPayrollService';
import { isSupabaseMode } from '../utils/dataMode';
import { getTodayVN } from '../utils/vnDate';

const fmtVnd = (n) => new Intl.NumberFormat('vi-VN').format(Math.round(Number(n || 0)));

const EMPTY_EMP_FORM = {
  id: null,
  employee_code: '',
  full_name: '',
  date_of_birth: '',
  gender: 'Nam',
  job_title: '',
  station_id: '',
  role_code: 'SALES',
  work_email: '',
  work_phone: '',
  hire_date: '',
  contract_type: 'HĐLĐ',
  probation_from: '',
  probation_to: '',
  official_contract_date: '',
  pit_method: 'PROGRESSIVE',
  annual_leave_balance: 12,
  is_station_bonus_lead: false,
  expense_account: '6411',
  employment_status: 'ACTIVE',
  // Sensitive
  cccd_no: '',
  personal_tax_code: '',
  bank_name: '',
  bank_branch: '',
  bank_account_no: '',
  probation_salary: 0,
  base_salary: 0,
  responsibility_salary: 0,
  hazard_allowance: 0,
  meal_allowance: 730000,
  fuel_phone_allowance: 0,
  seniority_allowance: 0,
  insurance_salary: 0,
  dependents_count: 0,
};

/**
 * Xuất Excel Danh sách Chuyển khoản Ngân hàng (DS CK)
 * - Bắt buộc ép kiểu chuỗi (t: 's', z: '@') cho cột SỐ TÀI KHOẢN giữ nguyên số 0 đầu
 * - Chỉ xuất nhân sự có net_bank_transfer > 0
 */
export function exportPayrollBankTransferXlsx({
  records = [],
  periodMonth = '',
  systemConfig = {},
  onAudit,
}) {
  const [yStr, mStr] = String(periodMonth || '2026-09').split('-');
  const monthLabel = `${mStr || '09'}/${yStr || '2026'}`;
  const legal = systemConfig?.companyLegal || {};
  const eligible = (records || []).filter((r) => Number(r.net_bank_transfer ?? r.net_salary ?? 0) > 0);
  if (eligible.length === 0) return { ok: false, error: 'Không có nhân sự nào có số tiền chuyển khoản > 0.' };

  const wsData = [
    [String(legal.companyName || 'DOANH NGHIỆP').toUpperCase()],
    [`MST: ${legal.taxCode || '—'}${legal.address ? ` • Đ/c: ${legal.address}` : ''}`],
    [`BẢNG CHUYỂN KHOẢN LƯƠNG THÁNG ${monthLabel}`],
    [],
    ['STT', 'MSNV', 'HO VA TEN', 'SỐ TÀI KHOẢN', 'NGƯỜI THỤ HƯỞNG', 'NGÂN HÀNG THỤ HƯỞNG', 'SO TIEN', 'CHI TIẾT THANH TOÁN'],
  ];

  let totalAmount = 0;
  eligible.forEach((r, idx) => {
    const amt = Math.round(Number(r.net_bank_transfer ?? r.net_salary ?? 0));
    totalAmount += amt;
    const rawAcc = String(r.bank_account_no || '').trim() ||
      (String(r.bank_info || '').includes('-') ? String(r.bank_info).split('-').slice(1).join('-').trim() : '');
    const bankName = String(r.bank_name || '').trim() ||
      (String(r.bank_info || '').includes('-') ? String(r.bank_info).split('-')[0].trim() : '');
    const fullName = String(r.full_name || '').trim();
    wsData.push([
      idx + 1,
      String(r.emp_code || r.employee_code || ''),
      fullName,
      rawAcc,
      fullName.toUpperCase(),
      [bankName, r.bank_branch].filter(Boolean).join(' - '),
      amt,
      `Thanh toan luong T${mStr}/${yStr} - ${fullName}`,
    ]);
  });

  wsData.push(['', '', 'TỔNG CỘNG', '', '', '', totalAmount, `${eligible.length} nhân sự`]);
  wsData.push([]);
  wsData.push(['', 'Người lập biểu', '', '', 'Kế toán trưởng', '', 'Giám đốc', '']);
  wsData.push(['', legal.signatories?.preparer || '', '', '', legal.signatories?.chiefAccountant || '', '', legal.signatories?.director || '', '']);

  const ws = XLSX.utils.aoa_to_sheet(wsData);

  // BẮT BUỘC ép kiểu Text (t: 's', z: '@') cho cột D (SỐ TÀI KHOẢN, index 3) giữ nguyên số 0 đầu
  for (let rowIdx = 5; rowIdx < 5 + eligible.length; rowIdx += 1) {
    const cellRef = XLSX.utils.encode_cell({ r: rowIdx, c: 3 });
    if (ws[cellRef]) {
      ws[cellRef].t = 's';
      ws[cellRef].v = String(ws[cellRef].v ?? '');
      ws[cellRef].z = '@';
    }
    const amtRef = XLSX.utils.encode_cell({ r: rowIdx, c: 6 });
    if (ws[amtRef]) ws[amtRef].z = '#,##0';
  }
  const totalRef = XLSX.utils.encode_cell({ r: 5 + eligible.length, c: 6 });
  if (ws[totalRef]) ws[totalRef].z = '#,##0';

  ws['!cols'] = [
    { wch: 6 },
    { wch: 12 },
    { wch: 24 },
    { wch: 20 },
    { wch: 24 },
    { wch: 28 },
    { wch: 16 },
    { wch: 36 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'DS CK');
  XLSX.writeFile(wb, `DS_CK_Luong_${periodMonth}.xlsx`);

  onAudit?.({
    action: 'EXPORT_BANK_TRANSFER_LIST',
    action_name: `Xuất Excel DS CK ngân hàng tháng ${monthLabel}`,
    module: 'HRPayroll',
    module_name: 'Nhân sự & Tiền lương',
    target_id: periodMonth,
    target_name: `DS_CK_Luong_${periodMonth}.xlsx`,
    note: `${eligible.length} nhân sự • Tổng chuyển khoản: ${fmtVnd(totalAmount)} đ`,
  });

  return { ok: true, count: eligible.length, totalAmount };
}

/**
 * Xuất Excel Danh sách Tiền mặt / Giữ lương (TM-G.LUONG)
 */
export function exportPayrollCashHoldXlsx({
  records = [],
  periodMonth = '',
  systemConfig = {},
  onAudit,
}) {
  const [yStr, mStr] = String(periodMonth || '2026-09').split('-');
  const monthLabel = `${mStr || '09'}/${yStr || '2026'}`;
  const legal = systemConfig?.companyLegal || {};
  const cashRows = (records || []).filter((r) => Number(r.cash_or_hold_amount || 0) > 0);
  if (cashRows.length === 0) return { ok: false, error: 'Không có nhân sự nào có khoản Tiền mặt / Giữ lương.' };

  const wsData = [
    [String(legal.companyName || 'DOANH NGHIỆP').toUpperCase()],
    [`DANH SÁCH CHI TIỀN MẶT / GIỮ LƯƠNG (TM-G.LUONG) THÁNG ${monthLabel}`],
    [],
    ['STT', 'MSNV', 'HỌ VÀ TÊN', 'ĐƠN VỊ', 'THỰC LĨNH', 'TẠM ỨNG', 'TIỀN MẶT / GIỮ LƯƠNG', 'GHI CHÚ'],
  ];

  let totalCash = 0;
  cashRows.forEach((r, idx) => {
    const c = Math.round(Number(r.cash_or_hold_amount || 0));
    totalCash += c;
    wsData.push([
      idx + 1,
      String(r.emp_code || r.employee_code || ''),
      String(r.full_name || ''),
      String(r.station_name || r.department_code || 'VP'),
      Math.round(Number(r.net_salary || 0)),
      Math.round(Number(r.salary_advance_deducted || 0)),
      c,
      String(r.note || ''),
    ]);
  });
  wsData.push(['', '', 'TỔNG CỘNG', '', '', '', totalCash, `${cashRows.length} nhân sự`]);

  const ws = XLSX.utils.aoa_to_sheet(wsData);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'TM-G.LUONG');
  XLSX.writeFile(wb, `TM_G_LUONG_${periodMonth}.xlsx`);

  onAudit?.({
    action: 'EXPORT_BANK_TRANSFER_LIST',
    action_name: `Xuất Excel TM-G.LUONG tháng ${monthLabel}`,
    module: 'HRPayroll',
    module_name: 'Nhân sự & Tiền lương',
    target_id: periodMonth,
    target_name: `TM_G_LUONG_${periodMonth}.xlsx`,
    note: `${cashRows.length} nhân sự • Tổng TM/Giữ lương: ${fmtVnd(totalCash)} đ`,
  });

  return { ok: true, count: cashRows.length, totalCash };
}

/**
 * Tab Hồ sơ Nhân sự 2026 (employees_basic + employees_sensitive)
 */
export function EmployeeDirectoryPanel({
  staffList = [],
  stations = [],
  userProfile = null,
  isDirectorOrAccountant = false,
  onRefresh,
  onSaveLocal,
  onNotify,
  onError,
}) {
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(EMPTY_EMP_FORM);
  const [showResigned, setShowResigned] = useState(false);

  const visibleStaff = useMemo(
    () =>
      (staffList || []).filter((e) => {
        const isResigned = e.employment_status === 'RESIGNED' || e.is_active === false;
        return showResigned ? true : !isResigned;
      }),
    [staffList, showResigned]
  );

  const openCreate = () => {
    setForm({ ...EMPTY_EMP_FORM, employee_code: `NV-${String((staffList || []).length + 1).padStart(3, '0')}` });
    setModalOpen(true);
  };

  const openEdit = (emp) => {
    setForm({
      ...EMPTY_EMP_FORM,
      ...emp,
      id: emp.id || null,
      employee_code: emp.employee_code || emp.emp_code || '',
      station_id: emp.station_id ? String(emp.station_id) : '',
      work_email: emp.work_email || emp.email || '',
      work_phone: emp.work_phone || emp.phone || '',
      job_title: emp.job_title || emp.role_name || '',
    });
    setModalOpen(true);
  };

  const handleStationChange = (nextStationId) => {
    const st = (stations || []).find((s) => String(s.id) === String(nextStationId)) || null;
    const suggestedAcc = suggestEmployeeExpenseAccount({ ...form, station_id: nextStationId || null }, st);
    setForm((prev) => ({
      ...prev,
      station_id: nextStationId,
      expense_account: suggestedAcc,
    }));
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!form.employee_code.trim() || !form.full_name.trim()) {
      onError?.('Vui lòng nhập đầy đủ Mã NV và Họ tên.');
      return;
    }
    setSaving(true);
    try {
      const basicPayload = {
        id: form.id || undefined,
        employee_code: form.employee_code.trim(),
        full_name: form.full_name.trim(),
        date_of_birth: form.date_of_birth || null,
        gender: form.gender || null,
        job_title: form.job_title || null,
        station_id: form.station_id || null,
        role_code: form.role_code || 'SALES',
        work_email: form.work_email || null,
        work_phone: form.work_phone || null,
        hire_date: form.hire_date || null,
        contract_type: form.contract_type || 'HĐLĐ',
        probation_from: form.probation_from || null,
        probation_to: form.probation_to || null,
        official_contract_date: form.official_contract_date || null,
        pit_method: form.pit_method || 'PROGRESSIVE',
        annual_leave_balance: Number(form.annual_leave_balance || 0),
        is_station_bonus_lead: Boolean(form.is_station_bonus_lead),
        expense_account: form.expense_account || '6411',
        employment_status: form.employment_status || 'ACTIVE',
      };
      const sensPayload = {
        cccd_no: form.cccd_no || null,
        personal_tax_code: form.personal_tax_code || null,
        bank_name: form.bank_name || null,
        bank_branch: form.bank_branch || null,
        bank_account_no: form.bank_account_no || null,
        probation_salary: Number(form.probation_salary || 0),
        base_salary: Number(form.base_salary || 0),
        responsibility_salary: Number(form.responsibility_salary || 0),
        hazard_allowance: Number(form.hazard_allowance || 0),
        meal_allowance: Number(form.meal_allowance || 0),
        fuel_phone_allowance: Number(form.fuel_phone_allowance || 0),
        seniority_allowance: Number(form.seniority_allowance || 0),
        insurance_salary: Number(form.insurance_salary || 0),
        dependents_count: Math.max(0, Math.floor(Number(form.dependents_count || 0))),
      };

      if (isSupabaseMode() && userProfile?.company_id) {
        const res = await upsertEmployeeBasicAndSensitive({
          companyId: userProfile.company_id,
          employee: basicPayload,
          sensitive: isDirectorOrAccountant ? sensPayload : null,
        });
        if (res.error) {
          onError?.(res.error);
          return;
        }
        await onRefresh?.();
      } else {
        await onSaveLocal?.({ ...basicPayload, ...sensPayload });
      }
      setModalOpen(false);
      onNotify?.(`✓ Đã lưu hồ sơ nhân sự ${form.full_name} (${form.employee_code}).`);
    } finally {
      setSaving(false);
    }
  };

  const handleSoftResign = async (emp) => {
    const nextStatus = emp.employment_status === 'RESIGNED' || emp.is_active === false ? 'ACTIVE' : 'RESIGNED';
    if (isSupabaseMode() && userProfile?.company_id) {
      const res = await upsertEmployeeBasicAndSensitive({
        companyId: userProfile.company_id,
        employee: {
          ...emp,
          id: emp.id,
          employment_status: nextStatus,
          is_active: nextStatus === 'ACTIVE',
          resigned_date: nextStatus === 'RESIGNED' ? getTodayVN() : null,
        },
      });
      if (res.error) {
        onError?.(res.error);
        return;
      }
      await onRefresh?.();
    } else {
      await onSaveLocal?.({ ...emp, employment_status: nextStatus, is_active: nextStatus === 'ACTIVE' });
    }
    onNotify?.(`✓ Đã chuyển trạng thái ${emp.full_name} sang ${nextStatus === 'RESIGNED' ? 'Nghỉ việc (RESIGNED)' : 'Đang làm việc (ACTIVE)'}.`);
  };

  return (
    <div className="bg-white rounded-[var(--radius-lg)] border border-slate-200/80 overflow-hidden">
      <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900">Hồ sơ Nhân sự & Hợp đồng Lao động 2026</h2>
          <p className="text-xs text-slate-500">
            Tách bạch dữ liệu hành chính (employees_basic) và lương/PII (employees_sensitive). Hỗ trợ nghỉ việc mềm (RESIGNED), không xóa cứng.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs text-slate-600 flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={showResigned} onChange={(e) => setShowResigned(e.target.checked)} />
            <span>Hiện nhân sự nghỉ việc</span>
          </label>
          {isDirectorOrAccountant && (
            <Button variant="primary" size="sm" onClick={openCreate}>
              <i className="ph ph-user-plus"></i>
              + Thêm nhân sự mới
            </Button>
          )}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-xs text-left border-collapse">
          <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
            <tr>
              <th className="px-3 py-2.5">Mã NV</th>
              <th className="px-3 py-2.5">Họ tên & Chức danh</th>
              <th className="px-3 py-2.5">Trạm / Đơn vị</th>
              <th className="px-3 py-2.5">Loại HĐ & Thuế</th>
              <th className="px-3 py-2.5">TK Chi phí</th>
              <th className="px-3 py-2.5 text-right">Lương CB</th>
              <th className="px-3 py-2.5 text-center">NPT / Phép</th>
              <th className="px-3 py-2.5">Trạng thái</th>
              {isDirectorOrAccountant && <th className="px-3 py-2.5 text-right">Thao tác</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visibleStaff.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-8 text-center text-slate-500">
                  Chưa có hồ sơ nhân sự nào. Bấm <b>+ Thêm nhân sự mới</b> để khởi tạo danh sách nhân sự 2026.
                </td>
              </tr>
            ) : (
              visibleStaff.map((emp) => {
                const st = (stations || []).find((s) => String(s.id) === String(emp.station_id));
                const isResigned = emp.employment_status === 'RESIGNED' || emp.is_active === false;
                return (
                  <tr key={emp.id || emp.employee_code} className="hover:bg-slate-50/70">
                    <td className="px-3 py-2 font-mono font-semibold text-slate-800">{emp.employee_code || emp.emp_code || '—'}</td>
                    <td className="px-3 py-2">
                      <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                        <span>{emp.full_name}</span>
                        {emp.is_station_bonus_lead && (
                          <Badge tone="amber" variant="soft">CHT 20%</Badge>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">{emp.job_title || emp.role_name || emp.role_code}</div>
                    </td>
                    <td className="px-3 py-2">
                      {st ? (
                        <span>
                          {st.station_code} {st.ownership_type === 'BCC' && <Badge tone="teal" variant="soft">BCC</Badge>}
                        </span>
                      ) : (
                        <span className="text-slate-500">Văn phòng (VP)</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <span className="font-semibold">{emp.contract_type || 'HĐLĐ'}</span>
                      <span className="text-slate-400 mx-1">•</span>
                      <span>{emp.pit_method === 'FLAT_10' ? 'Khấu trừ 10%' : 'Lũy tiến 5 bậc'}</span>
                    </td>
                    <td className="px-3 py-2 font-mono font-semibold text-[var(--teal)]">
                      {emp.expense_account || suggestEmployeeExpenseAccount(emp, st)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">{fmtVnd(emp.base_salary)}</td>
                    <td className="px-3 py-2 text-center font-mono">
                      {Number(emp.dependents_count || 0)} NPT • {Number(emp.annual_leave_balance || 0)}p
                    </td>
                    <td className="px-3 py-2">
                      <Badge tone={isResigned ? 'slate' : 'emerald'} variant="soft">
                        {isResigned ? 'RESIGNED' : 'ACTIVE'}
                      </Badge>
                    </td>
                    {isDirectorOrAccountant && (
                      <td className="px-3 py-2 text-right space-x-1.5 whitespace-nowrap">
                        <button type="button" onClick={() => openEdit(emp)} className="text-[var(--teal)] hover:underline font-semibold">
                          Sửa
                        </button>
                        <button type="button" onClick={() => handleSoftResign(emp)} className="text-amber-700 hover:underline font-semibold">
                          {isResigned ? 'Khôi phục' : 'Nghỉ việc'}
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Modal Thêm / Sửa nhân sự basic + sensitive */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-3">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-3xl max-h-[90vh] overflow-y-auto p-5">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 mb-4">
              <h3 className="text-sm font-bold text-slate-900">
                {form.id ? `Cập nhật Hồ sơ Nhân sự — ${form.full_name}` : 'Thêm Nhân sự Mới (Chuẩn Bảng lương 2026)'}
              </h3>
              <button type="button" onClick={() => setModalOpen(false)} className="text-slate-400 hover:text-slate-700">
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            <form onSubmit={handleSave} className="space-y-4 text-xs">
              <div className="font-bold text-slate-700 uppercase text-[11px]">I. Thông tin hành chính & Hợp đồng (employees_basic)</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Mã NV *</label>
                  <input required value={form.employee_code} onChange={(e) => setForm({ ...form, employee_code: e.target.value })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono" />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold mb-1">Họ và tên *</label>
                  <input required value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded" />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Ngày sinh</label>
                  <input type="date" value={form.date_of_birth || ''} onChange={(e) => setForm({ ...form, date_of_birth: e.target.value })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded" />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Chức danh</label>
                  <input value={form.job_title || ''} onChange={(e) => setForm({ ...form, job_title: e.target.value })} placeholder="VD: Cửa hàng trưởng / NVBH" className="w-full px-2.5 py-1.5 border border-slate-300 rounded" />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Trạm làm việc</label>
                  <select value={form.station_id} onChange={(e) => handleStationChange(e.target.value)} className="w-full px-2.5 py-1.5 border border-slate-300 rounded">
                    <option value="">— Khối Văn phòng (VP) —</option>
                    {(stations || []).map((st) => (
                      <option key={st.id} value={String(st.id)}>
                        {st.station_code} - {st.station_name} ({st.ownership_type === 'BCC' ? 'BCC' : 'Sở hữu'})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Loại hợp đồng</label>
                  <select value={form.contract_type} onChange={(e) => setForm({ ...form, contract_type: e.target.value })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded">
                    <option value="HĐLĐ">HĐLĐ (Chính thức — Đóng BHXH)</option>
                    <option value="HĐTV">HĐTV (Thử việc)</option>
                    <option value="HV">HV (Học việc)</option>
                    <option value="CTV">CTV (Cộng tác viên)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Hình thức tính Thuế TNCN</label>
                  <select value={form.pit_method} onChange={(e) => setForm({ ...form, pit_method: e.target.value })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded">
                    <option value="PROGRESSIVE">Biểu lũy tiến 5 bậc (2026)</option>
                    <option value="FLAT_10">Khấu trừ tại nguồn 10%</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">TK Chi phí Lương (TT99)</label>
                  <select value={form.expense_account} onChange={(e) => setForm({ ...form, expense_account: e.target.value })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono">
                    <option value="6411">6411 (NV Trạm sở hữu)</option>
                    <option value="641-BCC">641-BCC (NV Trạm BCC)</option>
                    <option value="632-BCC">632-BCC (Chi phí trực tiếp BCC)</option>
                    <option value="6421">6421 (NV Quản lý VP)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Ngày vào làm</label>
                  <input type="date" value={form.hire_date || ''} onChange={(e) => setForm({ ...form, hire_date: e.target.value })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded" />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Ngày ký HĐ chính thức</label>
                  <input type="date" value={form.official_contract_date || ''} onChange={(e) => setForm({ ...form, official_contract_date: e.target.value })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded" />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Phép năm tồn (ngày)</label>
                  <input type="number" step="0.5" value={form.annual_leave_balance} onChange={(e) => setForm({ ...form, annual_leave_balance: Number(e.target.value || 0) })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono" />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-lg cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(form.is_station_bonus_lead)}
                  onChange={(e) => setForm({ ...form, is_station_bonus_lead: e.target.checked })}
                />
                <span>Quản lý trạm nhận phần thưởng CHT (20% quỹ thưởng sản lượng trạm)</span>
              </label>

              {isDirectorOrAccountant && (
                <>
                  <div className="font-bold text-slate-700 uppercase text-[11px] pt-2 border-t border-slate-200">
                    II. Lương thỏa thuận, Phụ cấp & PII bảo mật (employees_sensitive)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block font-semibold mb-1">Số CCCD</label>
                      <input value={form.cccd_no || ''} onChange={(e) => setForm({ ...form, cccd_no: e.target.value })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono" />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">MST cá nhân</label>
                      <input value={form.personal_tax_code || ''} onChange={(e) => setForm({ ...form, personal_tax_code: e.target.value })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono" />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Số người phụ thuộc (NPT)</label>
                      <input type="number" min="0" value={form.dependents_count} onChange={(e) => setForm({ ...form, dependents_count: Number(e.target.value || 0) })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono" />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Số tài khoản nhận lương</label>
                      <input value={form.bank_account_no || ''} onChange={(e) => setForm({ ...form, bank_account_no: e.target.value })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono" />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Ngân hàng</label>
                      <input value={form.bank_name || ''} onChange={(e) => setForm({ ...form, bank_name: e.target.value })} placeholder="VD: ACB / Vietcombank" className="w-full px-2.5 py-1.5 border border-slate-300 rounded" />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Chi nhánh ngân hàng</label>
                      <input value={form.bank_branch || ''} onChange={(e) => setForm({ ...form, bank_branch: e.target.value })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded" />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Lương cơ bản (đ)</label>
                      <input type="number" value={form.base_salary} onChange={(e) => setForm({ ...form, base_salary: Number(e.target.value || 0) })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono" />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Lương thử việc (đ)</label>
                      <input type="number" value={form.probation_salary} onChange={(e) => setForm({ ...form, probation_salary: Number(e.target.value || 0) })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono" />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Lương trách nhiệm (đ)</label>
                      <input type="number" value={form.responsibility_salary} onChange={(e) => setForm({ ...form, responsibility_salary: Number(e.target.value || 0) })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono" />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">PC Độc hại (đ)</label>
                      <input type="number" value={form.hazard_allowance} onChange={(e) => setForm({ ...form, hazard_allowance: Number(e.target.value || 0) })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono" />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">PC Cơm trưa (đ)</label>
                      <input type="number" value={form.meal_allowance} onChange={(e) => setForm({ ...form, meal_allowance: Number(e.target.value || 0) })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono" />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">PC Xăng / Điện thoại (đ)</label>
                      <input type="number" value={form.fuel_phone_allowance} onChange={(e) => setForm({ ...form, fuel_phone_allowance: Number(e.target.value || 0) })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono" />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">PC Thâm niên (đ/tháng)</label>
                      <input type="number" value={form.seniority_allowance} onChange={(e) => setForm({ ...form, seniority_allowance: Number(e.target.value || 0) })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono" />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block font-semibold mb-1">Mức lương đóng BHXH (đ — để 0 tự lấy Lương CB + PC Độc hại cho HĐLĐ)</label>
                      <input type="number" value={form.insurance_salary} onChange={(e) => setForm({ ...form, insurance_salary: Number(e.target.value || 0) })} className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono" />
                    </div>
                  </div>
                </>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <Button type="button" variant="secondary" size="sm" onClick={() => setModalOpen(false)}>Hủy</Button>
                <Button type="submit" variant="primary" size="sm" disabled={saving}>
                  {saving ? 'Đang lưu...' : 'Lưu Hồ Sơ Nhân Sự'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Thanh công cụ Bảng lương 2026: Thưởng sản lượng theo trạm + Xuất DS CK / TM-G.LUONG + In Phiếu lương
 */
export function Payroll2026BonusAndExportBar({
  periodMonth,
  stations = [],
  staffList = [],
  payrollRecords = [],
  shiftLogs = [],
  systemConfig = {},
  isDirectorOrAccountant = false,
  onApplyCalculatedBatch,
  onOpenBulkPayslip,
  onAudit,
  onNotify,
  onError,
}) {
  const policy = useMemo(() => resolvePayrollPolicy(systemConfig || DEFAULT_PAYROLL_POLICY_2026), [systemConfig]);
  const [selectedStationId, setSelectedStationId] = useState('');
  const [manualLiters, setManualLiters] = useState('');
  const [calculating, setCalculating] = useState(false);

  const stationLitersMap = useMemo(() => {
    const map = {};
    (shiftLogs || []).forEach((sh) => {
      if (!String(sh.shift_date || sh.date || '').startsWith(periodMonth)) return;
      const sid = String(sh.station_id || '');
      if (!sid) return;
      const liters = Number(sh.total_sold_liters || sh.total_liters || 0);
      map[sid] = (map[sid] || 0) + liters;
    });
    return map;
  }, [shiftLogs, periodMonth]);

  const effectiveStation = (stations || []).find((s) => String(s.id) === String(selectedStationId)) || (stations || [])[0] || null;
  const effectiveLiters = manualLiters !== '' ? Number(manualLiters || 0) : Number(stationLitersMap[String(effectiveStation?.id || '')] || 0);

  const stationEmps = useMemo(
    () => (staffList || []).filter((e) => effectiveStation && String(e.station_id) === String(effectiveStation.id)),
    [staffList, effectiveStation]
  );

  const bonusPreview = useMemo(
    () =>
      calculateStationVolumeBonus({
        stationId: effectiveStation?.id,
        stationCode: effectiveStation?.station_code,
        soldLiters: effectiveLiters,
        employees: stationEmps,
        policy,
      }),
    [effectiveStation, effectiveLiters, stationEmps, policy]
  );

  const hasCashHold = useMemo(
    () => (payrollRecords || []).some((r) => Number(r.cash_or_hold_amount || 0) > 0),
    [payrollRecords]
  );

  if (!isDirectorOrAccountant) return null;

  const handleCalculate2026Payroll = async () => {
    const activeStaff = (staffList || []).filter(
      (e) => e.is_active !== false && String(e.employment_status || 'ACTIVE').toUpperCase() !== 'RESIGNED'
    );
    if (activeStaff.length === 0) {
      onError?.('Chưa có nhân sự đang làm việc trong tab Hồ sơ Nhân sự.');
      return;
    }
    setCalculating(true);
    try {
      // Tính quỹ thưởng sản lượng cho từng trạm
      const bonusByEmpId = {};
      (stations || []).forEach((st) => {
        const stEmps = activeStaff.filter((e) => String(e.station_id) === String(st.id));
        const liters =
          effectiveStation && String(st.id) === String(effectiveStation.id) && manualLiters !== ''
            ? Number(manualLiters || 0)
            : Number(stationLitersMap[String(st.id)] || 0);
        const res = calculateStationVolumeBonus({
          stationId: st.id,
          stationCode: st.station_code,
          soldLiters: liters,
          employees: stEmps,
          policy,
        });
        Object.assign(bonusByEmpId, res.employeeBonusMap || {});
      });

      const existingMap = new Map((payrollRecords || []).map((r) => [String(r.employee_id || r.id), r]));
      const calculated = activeStaff.map((emp) => {
        const prevRow = existingMap.get(String(emp.id)) || {};
        const st = (stations || []).find((s) => String(s.id) === String(emp.station_id)) || null;
        const calc = calculateEmployeePayroll2026({
          employee: emp,
          attendance: {
            official_work_days: Number(prevRow.official_work_days || policy.standard_work_days || 26),
            probation_work_days: Number(prevRow.probation_work_days || 0),
            holiday_days: Number(prevRow.holiday_days || 0),
            paid_leave_days: Number(prevRow.paid_leave_days || 0),
            unpaid_leave_days: Number(prevRow.unpaid_leave_days || 0),
            extra_shift_count: Number(prevRow.extra_shift_count || 0),
          },
          volumeBonus: bonusByEmpId[String(emp.id)] || Number(prevRow.volume_bonus || 0),
          adjustments: {
            shift_diff_adj: Number(prevRow.shift_diff_adj || 0),
            unpaid_leave_deduction: Number(prevRow.unpaid_leave_deduction || 0),
            other_adjustment: Number(prevRow.other_adjustment || 0),
            salary_advance_deducted: Number(prevRow.salary_advance_deducted || 0),
            cash_or_hold_amount: Number(prevRow.cash_or_hold_amount || 0),
          },
          periodMonth,
          station: st,
          policy,
        });
        return {
          ...prevRow,
          ...calc,
          id: prevRow.id || emp.id,
          emp_code: emp.employee_code || emp.emp_code,
          full_name: emp.full_name,
          role_name: emp.job_title || emp.role_name,
          station_name: st?.station_name || 'Văn phòng',
          department_code: st?.station_code || 'VP',
          bank_name: emp.bank_name || '',
          bank_branch: emp.bank_branch || '',
          bank_account_no: emp.bank_account_no || '',
          bank_info: emp.bank_info || [emp.bank_name, emp.bank_account_no].filter(Boolean).join(' - '),
        };
      });

      const res = await onApplyCalculatedBatch?.(periodMonth, calculated);
      if (res && res.success === false) {
        onError?.(res.error || 'Không thể lưu bảng lương 2026.');
        return;
      }
      onNotify?.(`✓ Đã tính & đồng bộ Bảng lương 2026 cho ${calculated.length} nhân sự kỳ ${periodMonth} (KPCĐ: ${policy.enable_union_fee ? 'BẬT' : 'TẮT = 0đ'}).`);
    } finally {
      setCalculating(false);
    }
  };

  return (
    <div className="bg-white rounded-[var(--radius-lg)] border border-slate-200/80 p-4 space-y-3 text-xs print:hidden">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold text-slate-800 flex items-center gap-1.5">
            <i className="ph ph-medal text-amber-600 text-base"></i>
            Thưởng sản lượng theo trạm & Công cụ Lương 2026
          </span>
          <Badge tone={policy.enable_union_fee ? 'emerald' : 'slate'} variant="soft">
            KPCĐ 2%: {policy.enable_union_fee ? 'BẬT (3382)' : 'TẮT (0 đ)'}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              const r = exportPayrollBankTransferXlsx({ records: payrollRecords, periodMonth, systemConfig, onAudit });
              if (!r.ok) onError?.(r.error);
              else onNotify?.(`✓ Đã xuất file Excel DS CK (${r.count} nhân sự, tổng ${fmtVnd(r.totalAmount)} đ — cột STK định dạng Text).`);
            }}
          >
            <i className="ph ph-file-xls text-emerald-700"></i>
            Xuất Excel DS CK
          </Button>

          {hasCashHold && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                const r = exportPayrollCashHoldXlsx({ records: payrollRecords, periodMonth, systemConfig, onAudit });
                if (!r.ok) onError?.(r.error);
                else onNotify?.(`✓ Đã xuất file Excel TM-G.LUONG (${r.count} nhân sự).`);
              }}
            >
              <i className="ph ph-money text-amber-700"></i>
              Xuất TM-G.LUONG
            </Button>
          )}

          <Button
            variant="secondary"
            size="sm"
            onClick={() => onOpenBulkPayslip?.(payrollRecords)}
          >
            <i className="ph ph-printer text-[var(--teal)]"></i>
            In Phiếu Lương Hàng Loạt
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5 p-3 bg-slate-50 rounded-lg border border-slate-200/70">
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">Trạm tính thưởng sản lượng</label>
          <select
            value={effectiveStation?.id || ''}
            onChange={(e) => { setSelectedStationId(e.target.value); setManualLiters(''); }}
            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded"
          >
            {(stations || []).map((st) => (
              <option key={st.id} value={String(st.id)}>
                {st.station_code} - {st.station_name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">Sản lượng lít trong kỳ (tự kéo M16 hoặc nhập tay)</label>
          <input
            type="number"
            value={manualLiters !== '' ? manualLiters : effectiveLiters}
            onChange={(e) => setManualLiters(e.target.value)}
            className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded font-mono"
          />
        </div>
        <div className="flex flex-col justify-center">
          <div className="text-[11px] text-slate-500">
            Đơn giá bậc: <b className="text-slate-900 font-mono">{bonusPreview.rateVndPerLiter} đ/L</b> • Quỹ thưởng: <b className="text-emerald-700 font-mono">{fmtVnd(bonusPreview.totalFund)} đ</b>
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            CHT ({bonusPreview.leadCount}): <b className="font-mono">{fmtVnd(bonusPreview.perLeadBonus)} đ</b> • NV ({bonusPreview.staffCount}): <b className="font-mono">{fmtVnd(bonusPreview.perStaffBonus)} đ</b>
          </div>
        </div>
        <div className="flex items-end justify-end">
          <Button variant="primary" size="sm" disabled={calculating} onClick={handleCalculate2026Payroll}>
            <i className="ph ph-calculator"></i>
            {calculating ? 'Đang tính...' : 'Tính & Lưu Bảng Lương 2026'}
          </Button>
        </div>
      </div>

      <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
        <i className="ph ph-info text-[var(--teal)]"></i>
        <span>
          Hạch toán TT99 tự động sinh chứng từ <b>PKT</b> tách rõ <b>6411</b> (Trạm sở hữu), <b>641-BCC</b> (Trạm BCC theo <code>station_id</code> — lưu ý không nhập trùng chi phí lương này vào Biên bản chia lãi BCC) và <b>6421</b> (Văn phòng).
        </span>
      </p>
    </div>
  );
}
