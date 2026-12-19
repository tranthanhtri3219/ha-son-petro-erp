import React, { useMemo } from 'react';
import { createPortal } from 'react-dom';
import BrandLogo from './BrandLogo';
import { Button } from './ui/IndustrialUI';

const fmtVnd = (n) => new Intl.NumberFormat('vi-VN').format(Math.round(Number(n || 0)));

/**
 * Modal xem trước & In Phiếu Lương chuẩn mẫu PHIẾU LƯƠNG 2026 (A5/A4)
 * - Hỗ trợ In 1 nhân sự hoặc In hàng loạt cả trạm/tháng (tự ngắt trang @media print)
 * - Chỉ hiển thị cho DIRECTOR / ACCOUNTANT
 * - Logo lấy từ Supabase Storage company-branding (không Base64)
 */
export default function PayrollPayslipPrint({
  isOpen,
  onClose,
  records = [],
  periodMonth = '',
  systemConfig = {},
  enableUnionFee = false,
  onLogPrintAudit,
}) {
  const [yStr, mStr] = String(periodMonth || '2026-09').split('-');
  const monthLabel = `${mStr || '09'}/${yStr || '2026'}`;
  const legal = systemConfig?.companyLegal || {};

  const safeRecords = useMemo(() => (Array.isArray(records) ? records : []), [records]);

  if (!isOpen || safeRecords.length === 0 || typeof document === 'undefined') return null;

  const handlePrint = () => {
    if (typeof onLogPrintAudit === 'function') {
      onLogPrintAudit({
        action: 'PRINT_PAYSLIP',
        action_name: `In Phiếu lương kỳ ${monthLabel} (${safeRecords.length} nhân sự)`,
        module: 'HRPayroll',
        module_name: 'Nhân sự & Tiền lương',
        target_id: periodMonth,
        target_name: safeRecords.length === 1
          ? `${safeRecords[0].emp_code || safeRecords[0].employee_code || ''} - ${safeRecords[0].full_name || ''}`
          : `Hàng loạt ${safeRecords.length} phiếu lương tháng ${monthLabel}`,
        note: `In phiếu lương tháng ${monthLabel}`,
      });
    }
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  };

  const modalNode = (
    <div
      id="payroll-payslip-print-portal"
      className="fixed inset-0 z-[200] bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 print:static print:inset-auto print:bg-white print:p-0 print:block"
    >
      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 15mm 15mm 15mm 20mm; }
          body > *:not(#payroll-payslip-print-portal) { display: none !important; }
          #payroll-payslip-print-portal {
            position: static !important;
            display: block !important;
            background: #ffffff !important;
            padding: 0 !important;
            margin: 0 !important;
            overflow: visible !important;
          }
          #payroll-payslip-print-root,
          #payroll-payslip-print-root * {
            font-family: 'Times New Roman', Times, 'Liberation Serif', serif !important;
            color: #000000 !important;
            border-color: #000000 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
        }
      `}</style>
      <div className="bg-white rounded-xl border border-slate-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden print:max-w-none print:max-h-none print:border-0 print:rounded-none print:block">
        {/* Thanh công cụ không in */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 bg-slate-50 print:hidden">
          <div className="flex items-center gap-2 min-w-0">
            <i className="ph ph-printer text-lg text-[var(--teal)]"></i>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900 truncate">
                Xem trước & In Phiếu Lương — Tháng {monthLabel}
              </h3>
              <p className="text-xs text-slate-500">
                {safeRecords.length === 1
                  ? `Phiếu lương cá nhân: ${safeRecords[0].full_name || ''}`
                  : `In hàng loạt ${safeRecords.length} phiếu lương (tự ngắt trang mỗi nhân sự)`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button variant="primary" size="sm" onClick={handlePrint}>
              <i className="ph ph-printer"></i>
              In Phiếu Lương ({safeRecords.length})
            </Button>
            <Button variant="ghost" size="sm" onClick={onClose}>
              Đóng
            </Button>
          </div>
        </div>

        {/* Vùng nội dung in */}
        <div
          id="payroll-payslip-print-root"
          className="overflow-y-auto p-4 sm:p-6 space-y-6 bg-slate-100/60 print:bg-white print:p-0 print:space-y-0 print:overflow-visible"
        >
          {safeRecords.map((rec, idx) => {
            const showUnion = Boolean(enableUnionFee || Number(rec.employee_union_fee || 0) > 0);
            const totalDeductions =
              Number(rec.employee_bhxh_bhyt_bhtn || 0) +
              Number(rec.pit_tax || 0) +
              (showUnion ? Number(rec.employee_union_fee || 0) : 0);

            return (
              <div
                key={rec.id || rec.employee_id || idx}
                className="legal-a4-doc bg-white border border-black p-6 text-black text-[11pt] leading-[1.4] print:border-0 print:rounded-none print:p-0"
                style={{ pageBreakAfter: idx < safeRecords.length - 1 ? 'always' : 'auto' }}
              >
                {/* Header Công ty chuẩn văn bản nhà nước */}
                <div className="flex items-start justify-between gap-4 pb-3 border-b border-black">
                  <div className="flex items-start gap-2.5 flex-1 min-w-0">
                    <BrandLogo size="sm" hideIfEmpty className="h-8 w-auto object-contain shrink-0 mt-0.5" />
                    <div>
                      <div className="font-bold uppercase text-[11pt] leading-[1.3]">
                        {legal.companyName || 'DOANH NGHIỆP'}
                      </div>
                      <div className="text-[9.5pt] mt-0.5">
                        Mã số thuế: <b>{legal.taxCode || '—'}</b>
                      </div>
                      {legal.address ? <div className="text-[9.5pt]">Địa chỉ: {legal.address}</div> : null}
                    </div>
                  </div>
                  <div className="text-center shrink-0" style={{ minWidth: '68mm' }}>
                    <div className="font-bold uppercase text-[13pt] leading-tight">
                      PHIẾU LƯƠNG THÁNG {monthLabel}
                    </div>
                    <div className="italic text-[9.5pt] mt-0.5">
                      (Ban hành kèm theo Quy chế Tiền lương — TT 99/2025/TT-BTC)
                    </div>
                    <div className="text-[10pt] mt-0.5">
                      Mã NV: <b>{rec.emp_code || rec.employee_code || '—'}</b> — TK chi phí:{' '}
                      <b>{rec.expense_account || '6411'}</b>
                    </div>
                  </div>
                </div>

                {/* Thông tin nhân sự */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 py-2.5 border-b border-slate-200 text-[11.5px]">
                  <div><span className="text-slate-500">Họ và tên:</span> <b className="text-slate-900">{rec.full_name || '—'}</b></div>
                  <div><span className="text-slate-500">Chức danh:</span> <b>{rec.role_name || rec.job_title || '—'}</b></div>
                  <div><span className="text-slate-500">Đơn vị / Trạm:</span> <b>{rec.station_name || rec.department_code || 'Văn phòng'}</b></div>
                  <div><span className="text-slate-500">Tài khoản nhận:</span> <b className="font-mono">{rec.bank_account_no || rec.bank_info || '—'}</b></div>
                </div>

                {/* KHỐI 1: Thông tin lương thỏa thuận (6 cột) */}
                <div className="mt-3">
                  <div className="text-[11px] font-bold uppercase text-slate-700 mb-1">
                    I. Thông tin lương thỏa thuận & phụ cấp định mức
                  </div>
                  <table className="w-full border-collapse border border-slate-300 text-[11px]">
                    <thead>
                      <tr className="bg-slate-100 text-slate-700">
                        <th className="border border-slate-300 px-2 py-1 text-right">Lương cơ bản</th>
                        <th className="border border-slate-300 px-2 py-1 text-right">Lương trách nhiệm</th>
                        <th className="border border-slate-300 px-2 py-1 text-right">PC Độc hại</th>
                        <th className="border border-slate-300 px-2 py-1 text-right">PC Cơm trưa</th>
                        <th className="border border-slate-300 px-2 py-1 text-right">PC Xăng/ĐT</th>
                        <th className="border border-slate-300 px-2 py-1 text-right">PC Thâm niên</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="font-mono">
                        <td className="border border-slate-300 px-2 py-1 text-right">{fmtVnd(rec.base_salary)}</td>
                        <td className="border border-slate-300 px-2 py-1 text-right">{fmtVnd(rec.responsibility_salary)}</td>
                        <td className="border border-slate-300 px-2 py-1 text-right">{fmtVnd(rec.hazard_allowance)}</td>
                        <td className="border border-slate-300 px-2 py-1 text-right">{fmtVnd(rec.meal_allowance)}</td>
                        <td className="border border-slate-300 px-2 py-1 text-right">{fmtVnd(rec.fuel_phone_allowance)}</td>
                        <td className="border border-slate-300 px-2 py-1 text-right">{fmtVnd(rec.seniority_allowance)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {/* KHỐI 2 & 3: Ngày công (6 dòng) + Thu nhập chi tiết */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
                  <div>
                    <div className="text-[11px] font-bold uppercase text-slate-700 mb-1">
                      II. Chi tiết ngày công & Phép tồn (Công chuẩn: {rec.standard_days || 26} / {rec.calendar_days || 30} ngày)
                    </div>
                    <table className="w-full border-collapse border border-slate-300 text-[11px]">
                      <tbody>
                        <tr>
                          <td className="border border-slate-300 px-2 py-1">1. Công thử việc</td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-mono">{Number(rec.probation_work_days || 0)}</td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 px-2 py-1">2. Công chính thức thực tế</td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-mono">{Number(rec.official_work_days || rec.actual_work_units || 0)}</td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 px-2 py-1">3. Ngày nghỉ lễ hưởng lương (HL)</td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-mono">{Number(rec.holiday_days || 0)}</td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 px-2 py-1">4. Nghỉ phép năm (P)</td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-mono">{Number(rec.paid_leave_days || 0)}</td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 px-2 py-1">5. Nghỉ không lương (R/KL)</td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-mono">{Number(rec.unpaid_leave_days || 0)}</td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 px-2 py-1">6. Nghỉ chế độ (CĐ) • Phép tồn còn lại</td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-mono">
                            {Number(rec.regime_leave_days || 0)} • <b>{Number(rec.annual_leave_remaining || 0)}</b>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  <div>
                    <div className="text-[11px] font-bold uppercase text-slate-700 mb-1">
                      III. Tổng thu nhập phát sinh trong kỳ
                    </div>
                    <table className="w-full border-collapse border border-slate-300 text-[11px]">
                      <tbody>
                        <tr>
                          <td className="border border-slate-300 px-2 py-1">Lương ngày công</td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-mono">{fmtVnd(rec.workday_salary)}</td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 px-2 py-1">Tổng 4 khoản phụ cấp</td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-mono">{fmtVnd(rec.allowance_amount)}</td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 px-2 py-1">Thưởng sản lượng trạm</td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-mono">{fmtVnd(rec.volume_bonus)}</td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 px-2 py-1">Phụ cấp thông ca</td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-mono">{fmtVnd(rec.extra_shift_allowance)}</td>
                        </tr>
                        <tr>
                          <td className="border border-slate-300 px-2 py-1">Bù/trừ dư ca & Điều chỉnh khác</td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-mono">
                            {fmtVnd(Number(rec.shift_diff_adj || 0) + Number(rec.other_adjustment || 0) - Number(rec.unpaid_leave_deduction || 0))}
                          </td>
                        </tr>
                        <tr className="bg-slate-100 font-bold">
                          <td className="border border-slate-300 px-2 py-1">TỔNG THU NHẬP (GROSS)</td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-mono">{fmtVnd(rec.gross_salary)}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* KHỐI 4: Khấu trừ & Thực lĩnh */}
                <div className="mt-3">
                  <div className="text-[11px] font-bold uppercase text-slate-700 mb-1">
                    IV. Các khoản khấu trừ & Số tiền thực lĩnh
                  </div>
                  <table className="w-full border-collapse border border-slate-300 text-[11.5px]">
                    <tbody>
                      <tr>
                        <td className="border border-slate-300 px-2 py-1">
                          BHXH (8%) + BHYT (1,5%) + BHTN (1%) — Mức đóng: {fmtVnd(rec.insurance_salary)} đ
                        </td>
                        <td className="border border-slate-300 px-2 py-1 text-right font-mono text-rose-700 w-36">
                          -{fmtVnd(rec.employee_bhxh_bhyt_bhtn)}
                        </td>
                      </tr>
                      <tr>
                        <td className="border border-slate-300 px-2 py-1">
                          Thuế TNCN 2026 (NPT: {Number(rec.dependents_count || 0)} • Giảm trừ: {fmtVnd(Number(rec.personal_deduction || 15500000) + Number(rec.dependent_deduction || 0))} đ)
                        </td>
                        <td className="border border-slate-300 px-2 py-1 text-right font-mono text-rose-700">
                          -{fmtVnd(rec.pit_tax)}
                        </td>
                      </tr>
                      {showUnion && (
                        <tr>
                          <td className="border border-slate-300 px-2 py-1">Đoàn phí công đoàn (1%, trần 234.000 đ)</td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-mono text-rose-700">
                            -{fmtVnd(rec.employee_union_fee)}
                          </td>
                        </tr>
                      )}
                      <tr className="bg-slate-50 font-semibold">
                        <td className="border border-slate-300 px-2 py-1">Tổng khấu trừ bắt buộc</td>
                        <td className="border border-slate-300 px-2 py-1 text-right font-mono text-rose-700">-{fmtVnd(totalDeductions)}</td>
                      </tr>
                      <tr className="bg-emerald-50/70 font-bold">
                        <td className="border border-slate-300 px-2 py-1.5">LƯƠNG THỰC LĨNH (Làm tròn nghìn)</td>
                        <td className="border border-slate-300 px-2 py-1.5 text-right font-mono text-emerald-800">{fmtVnd(rec.net_salary)} đ</td>
                      </tr>
                      {Number(rec.salary_advance_deducted || 0) > 0 && (
                        <tr>
                          <td className="border border-slate-300 px-2 py-1">Trừ đã tạm ứng lương trong kỳ</td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-mono">-{fmtVnd(rec.salary_advance_deducted)} đ</td>
                        </tr>
                      )}
                      {Number(rec.cash_or_hold_amount || 0) > 0 && (
                        <tr>
                          <td className="border border-slate-300 px-2 py-1">Chi tiền mặt / Giữ lương (TM-G.LUONG)</td>
                          <td className="border border-slate-300 px-2 py-1 text-right font-mono">{fmtVnd(rec.cash_or_hold_amount)} đ</td>
                        </tr>
                      )}
                      <tr className="bg-[#F2F2F2] font-bold">
                        <td className="border border-black px-2 py-2 uppercase">
                          Số tiền chuyển khoản ngân hàng (DS CK)
                        </td>
                        <td className="border border-black px-2 py-2 text-right tabular-nums text-[11.5pt]">
                          {fmtVnd(rec.net_bank_transfer ?? rec.net_salary)} đ
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {/* Chữ ký */}
                <div className="signature-block grid grid-cols-2 gap-8 mt-6 pt-2 text-center text-[10.5pt]">
                  <div>
                    <div className="font-bold uppercase">Kế toán tiền lương</div>
                    <div className="italic text-[9.5pt]">(Ký, ghi rõ họ tên)</div>
                    <div className="h-20" />
                    {legal.signatories?.chiefAccountant ? (
                      <div className="font-bold">{legal.signatories.chiefAccountant}</div>
                    ) : null}
                  </div>
                  <div>
                    <div className="font-bold uppercase">Người lao động xác nhận</div>
                    <div className="italic text-[9.5pt]">(Ký, ghi rõ họ tên)</div>
                    <div className="h-20" />
                    {rec.full_name ? <div className="font-bold">{rec.full_name}</div> : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
}
