import React from 'react';

/**
 * Badge hiển thị trạng thái chuẩn hóa của chứng từ:
 * - POSTED: Đã khóa sổ
 * - PENDING: Chờ duyệt
 * - DRAFT: Bản nháp
 */
export default function DocStatusBadge({ status, className = '' }) {
  const normStatus = String(status || 'DRAFT').trim().toUpperCase();

  if (normStatus === 'POSTED') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 h-[20px] px-[6px] rounded-[var(--radius-sm)] text-[11px] font-semibold leading-4 bg-[var(--teal-soft)] text-[var(--teal)] whitespace-nowrap ${className}`.trim()}
        title="Chứng từ đã ghi sổ và khóa cứng. Cấm chỉnh sửa/xóa trực tiếp."
      >
        <i className="ph ph-lock-simple text-[12px]" aria-hidden="true"></i>
        <span>Đã khóa sổ</span>
      </span>
    );
  }

  if (normStatus === 'PENDING') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 h-[20px] px-[6px] rounded-[var(--radius-sm)] text-[11px] font-semibold leading-4 bg-[var(--fuel-soft)] text-[var(--ink)] whitespace-nowrap ${className}`.trim()}
        title="Chứng từ đang chờ Kế toán hoặc Ban Giám Đốc kiểm tra, phê duyệt."
      >
        <i className="ph ph-clock text-[12px]" aria-hidden="true"></i>
        <span>Chờ duyệt</span>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 h-[20px] px-[6px] rounded-[var(--radius-sm)] text-[11px] font-semibold leading-4 bg-[var(--surface-muted)] text-[var(--mute)] whitespace-nowrap ${className}`.trim()}
      title="Bản nháp. Người tạo hoặc Cửa hàng trưởng có thể hiệu chỉnh trước khi trình duyệt."
    >
      <i className="ph ph-file-dashed text-[12px]" aria-hidden="true"></i>
      <span>Bản nháp</span>
    </span>
  );
}
